//
//  OneAPIAuth.m
//  AI 工作台
//
//  设计要点：
//  - 登录窗口用 WKWebView 打开配置的 OneAPI 站点，站点自己的 SSO 流程在 WebView 内完成。
//  - 成功判据：当前 URL 在配置的站点域名下，且页面内 fetch('/api/user/self') 返回 success:true。
//  - Cookie 取自 WKWebsiteDataStore.defaultDataStore.httpCookieStore，
//    收集站点域名及其父域 Cookie，按 name 去重（站点域名优先）。
//  - 轮询校验（1.5s）而非只靠导航回调：SSO 多为整页跳转，但 SPA 路由不触发 didFinish；
//    轮询只在页面空闲且已回到站点域名时才发校验，避免打断登录跳转。
//  - 绝不打印 Cookie；错误信息里也不带 Cookie。
//

#import "OneAPIAuth.h"
#import <Security/Security.h>

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

NSString * const OneAPIAuthErrorDomain = @"com.local.aiworkbench.oneapi-auth";

static const NSTimeInterval kLoginWindowTimeout = 300.0;   // 5 分钟未完成视为失败
static const NSTimeInterval kSessionPollInterval = 1.5;

// 在 oneapi 页面内探测会话；不抛异常，统一返回 {status, body}。
static NSString * const kSessionProbeJS =
    @"return fetch('/api/user/self', {"
    @"  credentials: 'include',"
    @"  cache: 'no-store',"
    @"  headers: { 'Accept': 'application/json' }"
    @"})"
    @"  .then(function (resp) {"
    @"    return resp.text().then(function (text) {"
    @"      var body = null;"
    @"      try { body = JSON.parse(text); } catch (err) { body = null; }"
    @"      return { status: resp.status, body: body };"
    @"    });"
    @"  })"
    @"  .catch(function (err) { return { status: 0, body: null }; });";

static NSError *OneAPIAuthMakeError(OneAPIAuthErrorCode code, NSString *message) {
    NSString *desc = message.length ? message : @"OneAPI 登录失败";
    return [NSError errorWithDomain:OneAPIAuthErrorDomain
                               code:code
                           userInfo:@{NSLocalizedDescriptionKey: desc}];
}

@interface OneAPIAuth () <WKNavigationDelegate, WKUIDelegate, NSWindowDelegate>

@property (nonatomic, strong, nullable) NSWindow *loginWindow;
@property (nonatomic, strong, nullable) WKWebView *webView;
@property (nonatomic, strong, nullable) NSTimer *pollTimer;
@property (nonatomic, strong, nullable) NSDate *deadline;
@property (nonatomic, copy, nullable) void (^connectCompletion)(NSString *cookie, NSError *error);
@property (nonatomic, strong, nullable) OneAPIAuth *selfRetain;
@property (nonatomic) BOOL finished;
@property (nonatomic) BOOL verifying;
@property (nonatomic) NSUInteger generation;   // 防止回调里重连后旧会话误清自持
@property (nonatomic, readonly) NSString *baseHost;

@end

static NSString *OneAPICookieFilePath(void) {
    NSURL *base = [[NSFileManager defaultManager] URLForDirectory:NSApplicationSupportDirectory
                                                        inDomain:NSUserDomainMask
                                               appropriateForURL:nil
                                                          create:YES
                                                           error:nil];
    NSURL *dir = [[base URLByAppendingPathComponent:@"AI 工作台" isDirectory:YES]
                  URLByAppendingPathComponent:@"data" isDirectory:YES];
    [[NSFileManager defaultManager] createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];
    return [[dir URLByAppendingPathComponent:@".oneapi-cookie"] path];
}

static NSString *ReadCookieFile(void) {
    NSString *path = OneAPICookieFilePath();
    NSString *value = [NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil];
    return [value stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
}

static void WriteCookieFile(NSString *cookie) {
    if (cookie.length == 0) return;
    NSString *path = OneAPICookieFilePath();
    [cookie writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil];
    [[NSFileManager defaultManager] setAttributes:@{NSFilePosixPermissions: @0600}
                                     ofItemAtPath:path error:nil];
}

@implementation OneAPIAuth

- (void)dealloc {
    [_pollTimer invalidate];
}

- (NSString *)baseHost {
    NSString *value = [self.baseURLString stringByTrimmingCharactersInSet:
                       [NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (value.length == 0) {
        return @"";
    }
    NSURL *url = [NSURL URLWithString:value];
    return url.host.lowercaseString ?: @"";
}

#pragma mark - Cookie 持久化（Keychain，避免每次启动重新登录）

static NSString *const kOneAPICookieService = @"com.local.aiworkbench.oneapi";
static NSString *const kOneAPICookieAccount = @"session";

+ (NSString *)keychainCookie {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kOneAPICookieService,
        (__bridge id)kSecAttrAccount: kOneAPICookieAccount,
        (__bridge id)kSecReturnData: @YES,
        (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
    };
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (status != errSecSuccess || result == NULL) return @"";
    NSData *data = (__bridge_transfer NSData *)result;
    NSString *cookie = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return cookie ?: @"";
}

+ (void)storeKeychainCookie:(NSString *)cookie {
    if (cookie.length == 0) return;
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kOneAPICookieService,
        (__bridge id)kSecAttrAccount: kOneAPICookieAccount,
    };
    SecItemDelete((__bridge CFDictionaryRef)query);
    NSDictionary *attrs = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kOneAPICookieService,
        (__bridge id)kSecAttrAccount: kOneAPICookieAccount,
        (__bridge id)kSecValueData: [cookie dataUsingEncoding:NSUTF8StringEncoding],
        (__bridge id)kSecAttrAccessible: (__bridge id)kSecAttrAccessibleAfterFirstUnlock,
    };
    SecItemAdd((__bridge CFDictionaryRef)attrs, NULL);
}

#pragma mark - 静默读取 Cookie

- (void)loadCookieHeaderWithCompletion:(void (^)(NSString *cookie))completion {
    void (^deliver)(NSString *) = ^(NSString *cookie) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (completion) {
                completion(cookie ?: @"");
            }
        });
    };

    NSString *saved = ReadCookieFile();
    if (saved.length > 0) {
        deliver(saved);
        return;
    }

    WKHTTPCookieStore *store = [WKWebsiteDataStore defaultDataStore].httpCookieStore;
    if (!store) {
        deliver(@"");
        return;
    }
    [store getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        NSString *header = [self cookieHeaderFromCookies:cookies];
        if (header.length > 0) {
            WriteCookieFile(header);
        }
        deliver(header);
    }];
}

#pragma mark - 登录窗口

- (void)connectWithCompletion:(void (^)(NSString * _Nullable, NSError * _Nullable))completion {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (self.baseHost.length == 0) {
            if (completion) {
                completion(nil, OneAPIAuthMakeError(OneAPIAuthErrorLoadFailed,
                    @"未配置 OneAPI 地址（config.json: oneapi.base_url，需带 http(s)://）"));
            }
            return;
        }
        if (self.connectCompletion != nil || self.loginWindow != nil) {
            if (completion) {
                completion(nil, OneAPIAuthMakeError(OneAPIAuthErrorBusy, @"OneAPI 登录窗口已打开"));
            }
            return;
        }

        self.connectCompletion = completion;
        self.finished = NO;
        self.verifying = NO;
        self.generation += 1;
        self.deadline = [NSDate dateWithTimeIntervalSinceNow:kLoginWindowTimeout];
        // 窗口打开期间自持；finish 时释放，避免调用方未强引用导致窗口代理失效。
        self.selfRetain = self;

        [self presentLoginWindow];
    });
}

- (void)presentLoginWindow {
    WKWebViewConfiguration *configuration = [[WKWebViewConfiguration alloc] init];
    configuration.websiteDataStore = [WKWebsiteDataStore defaultDataStore]; // 持久化，重启仍可静默读 Cookie
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = YES;

    NSRect frame = NSMakeRect(0, 0, 960, 720);
    WKWebView *webView = [[WKWebView alloc] initWithFrame:frame configuration:configuration];
    webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    webView.navigationDelegate = self;
    webView.UIDelegate = self;

    NSWindow *window = [[NSWindow alloc] initWithContentRect:frame
                                                   styleMask:(NSWindowStyleMaskTitled |
                                                              NSWindowStyleMaskClosable |
                                                              NSWindowStyleMaskMiniaturizable |
                                                              NSWindowStyleMaskResizable)
                                                     backing:NSBackingStoreBuffered
                                                       defer:NO];
    window.title = @"连接 OneAPI";
    window.contentView = webView;
    window.releasedWhenClosed = NO;
    window.delegate = self;
    [window center];
    [window makeKeyAndOrderFront:nil];

    self.loginWindow = window;
    self.webView = webView;

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    [NSApp activateIgnoringOtherApps:YES];
#pragma clang diagnostic pop

    NSURL *homeURL = [NSURL URLWithString:self.baseURLString];
    NSURLRequest *request = [NSURLRequest requestWithURL:homeURL
                                             cachePolicy:NSURLRequestUseProtocolCachePolicy
                                         timeoutInterval:60.0];
    [webView loadRequest:request];

    self.pollTimer = [NSTimer scheduledTimerWithTimeInterval:kSessionPollInterval
                                                     target:self
                                                   selector:@selector(pollTimerFired:)
                                                   userInfo:nil
                                                    repeats:YES];
}

#pragma mark - 轮询与校验

- (void)pollTimerFired:(NSTimer *)timer {
    if (self.finished) {
        [timer invalidate];
        return;
    }
    if (self.deadline != nil && [self.deadline timeIntervalSinceNow] <= 0) {
        [self finishWithCookie:nil
                         error:OneAPIAuthMakeError(OneAPIAuthErrorTimeout, @"OneAPI 登录超时，请重试")];
        return;
    }

    WKWebView *webView = self.webView;
    if (webView == nil || webView.isLoading || self.verifying) {
        return; // 页面还在跳转，等下一轮
    }
    NSURL *url = webView.URL;
    if (![self isOneAPIURL:url]) {
        return; // 仍在 SSO / 空白页 / 其他中转页
    }
    [self verifySessionInWebView:webView];
}

- (void)verifySessionInWebView:(WKWebView *)webView {
    if (self.finished || self.verifying) {
        return;
    }
    self.verifying = YES;

    __weak typeof(self) weakSelf = self;
    [webView callAsyncJavaScript:kSessionProbeJS
                       arguments:@{}
                         inFrame:nil
                  inContentWorld:WKContentWorld.pageWorld
               completionHandler:^(id _Nullable result, NSError *_Nullable error) {
        __strong typeof(weakSelf) self_ = weakSelf;
        if (self_ == nil) {
            return;
        }
        self_.verifying = NO;
        if (self_.finished) {
            return;
        }
        if (error != nil || ![result isKindOfClass:[NSDictionary class]]) {
            return; // 页面切换中，下一轮再试
        }

        NSDictionary *probe = (NSDictionary *)result;
        NSDictionary *body = [probe[@"body"] isKindOfClass:[NSDictionary class]] ? probe[@"body"] : nil;
        if (![body[@"success"] boolValue]) {
            return; // 会话还没就绪 / 未登录，继续等
        }
        [self_ readCookieAndFinish];
    }];
}

- (void)readCookieAndFinish {
    if (self.finished) {
        return;
    }
    __weak typeof(self) weakSelf = self;
    [[WKWebsiteDataStore defaultDataStore].httpCookieStore
        getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
        NSString *header = [self cookieHeaderFromCookies:cookies];
        dispatch_async(dispatch_get_main_queue(), ^{
            __strong typeof(weakSelf) self_ = weakSelf;
            if (self_ == nil || self_.finished) {
                return;
            }
            if (header.length == 0) {
                [self_ finishWithCookie:nil
                                  error:OneAPIAuthMakeError(OneAPIAuthErrorCookieUnavailable,
                                                            @"登录成功但未取到 OneAPI Cookie")];
                return;
            }
            WriteCookieFile(header);
            [self_ finishWithCookie:header error:nil];
        });
    }];
}

#pragma mark - 收尾

- (void)finishWithCookie:(NSString *)cookie error:(NSError *)error {
    if (self.finished) {
        return;
    }
    self.finished = YES;

    [self.pollTimer invalidate];
    self.pollTimer = nil;

    WKWebView *webView = self.webView;
    webView.navigationDelegate = nil;
    webView.UIDelegate = nil;
    [webView stopLoading];

    NSWindow *window = self.loginWindow;
    window.delegate = nil;
    [window orderOut:nil];

    self.webView = nil;
    self.loginWindow = nil;
    self.deadline = nil;

    void (^completion)(NSString *, NSError *) = self.connectCompletion;
    self.connectCompletion = nil;
    NSUInteger generation = self.generation;

    if (completion) {
        completion(cookie, error);
    }
    // 最后释放自持；若回调里已重新 connect（generation 变化），不要动新的自持。
    if (self.generation == generation) {
        self.selfRetain = nil;
    }
}

#pragma mark - WKNavigationDelegate / WKUIDelegate

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    // 主路径是轮询；这里只在已经落到 oneapi 域时提前验一次，缩短等待。
    if (!self.finished && ![webView isLoading] && [self isOneAPIURL:webView.URL]) {
        [self verifySessionInWebView:webView];
    }
}

- (void)webView:(WKWebView *)webView
    didFailProvisionalNavigation:(WKNavigation *)navigation
                       withError:(NSError *)error {
    // SSO 登录过程里的中转失败多数可恢复；只有首次加载（还没有任何 URL）才判定失败。
    if (self.finished || webView.URL != nil) {
        return;
    }
    [self finishWithCookie:nil
                     error:OneAPIAuthMakeError(OneAPIAuthErrorLoadFailed,
                                               [NSString stringWithFormat:@"登录页加载失败：%@",
                                                error.localizedDescription ?: @"未知错误"])];
}

- (WKWebView *)webView:(WKWebView *)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
               forNavigationAction:(WKNavigationAction *)navigationAction
                    windowFeatures:(WKWindowFeatures *)windowFeatures {
    // SSO 可能用 window.open 起新窗口：在主 WebView 里原地加载。
    if (!navigationAction.targetFrame.isMainFrame) {
        [webView loadRequest:navigationAction.request];
    }
    return nil;
}

- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object != self.loginWindow) {
        return;
    }
    [self finishWithCookie:nil
                     error:OneAPIAuthMakeError(OneAPIAuthErrorCancelled, @"已取消 OneAPI 登录")];
}

#pragma mark - URL 判定

+ (BOOL)host:(NSString *)host matchesSuffix:(NSString *)suffix {
    NSString *lowered = host.lowercaseString;
    NSString *s = suffix.lowercaseString;
    if (lowered.length == 0 || s.length == 0) {
        return NO;
    }
    return [lowered isEqualToString:s] ||
           [lowered hasSuffix:[@"." stringByAppendingString:s]];
}

+ (BOOL)host:(NSString *)host isParentDomainOf:(NSString *)baseHost {
    NSString *h = host.lowercaseString ?: @"";
    NSString *b = baseHost.lowercaseString ?: @"";
    if (h.length == 0 || b.length == 0) {
        return NO;
    }
    if ([h hasPrefix:@"."]) {
        h = [h substringFromIndex:1];
    }
    return [b isEqualToString:h] ||
           [b hasSuffix:[@"." stringByAppendingString:h]];
}

- (BOOL)isOneAPIURL:(NSURL *)url {
    NSString *scheme = url.scheme.lowercaseString;
    if (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"]) {
        return NO;
    }
    return [OneAPIAuth host:url.host matchesSuffix:self.baseHost];
}

#pragma mark - Cookie 头拼接

/// 过滤站点域名及其父域的 Cookie，按 name 去重（站点域名优先），
/// 拼成 `name=value; name2=value2`。跳过已过期与非法名值；不排序无关 Cookie。
- (NSString *)cookieHeaderFromCookies:(NSArray<NSHTTPCookie *> *)cookies {
    NSMutableArray<NSString *> *specific = [NSMutableArray array];
    NSMutableArray<NSString *> *shared = [NSMutableArray array];

    // 两遍扫描：先收站点域名，再收父域共享 Cookie，保证同名时具体域名优先。
    for (NSHTTPCookie *cookie in cookies) {
        [self appendCookie:cookie toList:specific requireSpecific:YES];
    }
    for (NSHTTPCookie *cookie in cookies) {
        [self appendCookie:cookie toList:shared requireSpecific:NO];
    }

    NSMutableSet<NSString *> *names = [NSMutableSet set];
    NSMutableArray<NSString *> *pairs = [NSMutableArray array];
    for (NSArray<NSString *> *group in @[specific, shared]) {
        for (NSString *pair in group) {
            NSString *name = [[pair componentsSeparatedByString:@"="] firstObject];
            if (name.length == 0 || [names containsObject:name]) {
                continue;
            }
            [names addObject:name];
            [pairs addObject:pair];
        }
    }
    return [pairs componentsJoinedByString:@"; "];
}

- (void)appendCookie:(NSHTTPCookie *)cookie
              toList:(NSMutableArray<NSString *> *)list
      requireSpecific:(BOOL)requireSpecific {
    if (![cookie isKindOfClass:[NSHTTPCookie class]]) {
        return;
    }
    NSString *name = cookie.name ?: @"";
    NSString *value = cookie.value ?: @"";
    if (name.length == 0 || value.length == 0) {
        return;
    }
    // 过期 Cookie 不发送，避免服务端判会话失效。
    NSDate *expires = cookie.expiresDate;
    if (expires != nil && [expires compare:[NSDate date]] == NSOrderedAscending) {
        return;
    }
    NSString *domain = cookie.domain.lowercaseString ?: @"";
    BOOL isSpecific = [OneAPIAuth host:domain matchesSuffix:self.baseHost];
    BOOL isShared = [OneAPIAuth host:domain isParentDomainOf:self.baseHost];
    if (requireSpecific) {
        if (!isSpecific) {
            return;
        }
    } else if (!isShared || isSpecific) {
        return; // 父域这一遍只收共享域 Cookie，站点专属已在第一遍
    }
    // Cookie 头不能带控制字符；值内出现分号/换行一律丢弃该 Cookie。
    NSRange badRange = [name rangeOfCharacterFromSet:[NSCharacterSet controlCharacterSet]];
    if (badRange.location != NSNotFound) {
        return;
    }
    badRange = [value rangeOfCharacterFromSet:[NSCharacterSet controlCharacterSet]];
    if (badRange.location != NSNotFound) {
        return;
    }
    if ([value rangeOfString:@";"].location != NSNotFound) {
        return;
    }
    [list addObject:[NSString stringWithFormat:@"%@=%@", name, value]];
}

@end
