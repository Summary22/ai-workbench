#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

#import "StickyPanel.h"
#import "StatusBar.h"
#import "OneAPIAuth.h"
#import "AlertCenter.h"

static NSString *const kAppName = @"AI 工作台";
static NSString *const kLaunchAgentLabel = @"com.local.aiworkbench";

@interface AppDelegate : NSObject <NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSMenuDelegate, NSWindowDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, strong) StickyPanel *sticky;
@property (nonatomic, strong) WBAlertCenter *alertCenter;
@property (nonatomic, strong) StatusBar *statusBar;
@property (nonatomic, strong) OneAPIAuth *auth;
@property (nonatomic, strong) NSString *cookie;
@property (nonatomic, strong) NSTimer *refreshTimer;
@property (nonatomic, strong) NSMenuItem *pinItem;
@property (nonatomic, strong) NSMenuItem *launchItem;
@property (nonatomic, strong) NSURL *root;
@property (nonatomic, strong) NSURL *indexURL;
@property (nonatomic, strong) NSURL *collector;
@property (nonatomic, strong) NSURL *logURL;
@property (nonatomic, assign) BOOL refreshing;
@end

@implementation AppDelegate

#pragma mark - 生命周期

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    NSApp.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];

    NSError *error = nil;
    if (![self prepareRoot:&error]) {
        [self showFatal:@"初始化数据目录失败" detail:error.localizedDescription ?: @"未知错误"];
        return;
    }

    self.auth = [[OneAPIAuth alloc] init];
    self.auth.baseURLString = [self oneAPIBaseURLString];
    [self buildMainMenu];
    [self buildFullWindow];
    [self buildStatusBar];
    [self buildSticky];
    [self startAlertCenter];
    [self startAutoRefresh];

    __weak typeof(self) weakSelf = self;
    [self.auth loadCookieHeaderWithCompletion:^(NSString *cookie) {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self) return;
        self.cookie = cookie ?: @"";
        [self refreshAll:YES manual:NO];
    }];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return NO; // 关完整窗口不退出，便签继续常驻
}

#pragma mark - 目录与资源

- (BOOL)prepareRoot:(NSError **)outError {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSURL *base = [fm URLForDirectory:NSApplicationSupportDirectory
                             inDomain:NSUserDomainMask
                    appropriateForURL:nil
                               create:YES
                                error:outError];
    if (!base) return NO;

    self.root = [base URLByAppendingPathComponent:kAppName isDirectory:YES];
    NSURL *dataDir = [self.root URLByAppendingPathComponent:@"data" isDirectory:YES];
    NSURL *scriptsDir = [self.root URLByAppendingPathComponent:@"scripts" isDirectory:YES];
    if (![fm createDirectoryAtURL:self.root withIntermediateDirectories:YES attributes:nil error:outError]) return NO;
    if (![fm createDirectoryAtURL:dataDir withIntermediateDirectories:YES attributes:nil error:outError]) return NO;
    if (![fm createDirectoryAtURL:scriptsDir withIntermediateDirectories:YES attributes:nil error:outError]) return NO;

    self.indexURL = [self.root URLByAppendingPathComponent:@"index.html"];
    self.collector = [scriptsDir URLByAppendingPathComponent:@"collect.py"];
    self.logURL = [dataDir URLByAppendingPathComponent:@"collect.log"];

    NSURL *resource = [[NSBundle mainBundle] resourceURL];
    if (!resource) {
        if (outError) *outError = [NSError errorWithDomain:@"AIWorkbench" code:1
                                                  userInfo:@{NSLocalizedDescriptionKey: @"找不到应用资源目录"}];
        return NO;
    }
    NSURL *web = [resource URLByAppendingPathComponent:@"web" isDirectory:YES];

    // 代码资源每次启动覆盖；data/config/笔记不动
    [self copyReplace:[web URLByAppendingPathComponent:@"index.html"] to:self.indexURL];
    [self copyReplace:[web URLByAppendingPathComponent:@"sticky.html"]
                   to:[self.root URLByAppendingPathComponent:@"sticky.html"]];
    [self copyReplaceDir:[web URLByAppendingPathComponent:@"css"]
                      to:[self.root URLByAppendingPathComponent:@"css"]];
    [self copyReplaceDir:[web URLByAppendingPathComponent:@"js"]
                      to:[self.root URLByAppendingPathComponent:@"js"]];

    NSURL *seedData = [web URLByAppendingPathComponent:@"data/workbench-data.js"];
    NSURL *dataFile = [dataDir URLByAppendingPathComponent:@"workbench-data.js"];
    if (![fm fileExistsAtPath:dataFile.path] && [fm fileExistsAtPath:seedData.path]) {
        [fm copyItemAtURL:seedData toURL:dataFile error:nil];
    }

    // 采集脚本 + 告警评估器：每次启动覆盖，保证运行时与 bundle 一致
    for (NSString *name in @[@"collect.py", @"ops_health.py"]) {
        NSURL *src = [resource URLByAppendingPathComponent:[@"scripts/" stringByAppendingString:name]];
        NSURL *dst = [scriptsDir URLByAppendingPathComponent:name];
        if (![fm fileExistsAtPath:src.path]) continue;
        [fm removeItemAtURL:dst error:nil];
        [fm copyItemAtURL:src toURL:dst error:nil];
    }

    NSURL *exampleSrc = [resource URLByAppendingPathComponent:@"config.example.json"];
    NSURL *exampleDst = [self.root URLByAppendingPathComponent:@"config.example.json"];
    if ([fm fileExistsAtPath:exampleSrc.path]) {
        [fm removeItemAtURL:exampleDst error:nil];
        [fm copyItemAtURL:exampleSrc toURL:exampleDst error:nil];
    }

    NSURL *readmeSrc = [resource URLByAppendingPathComponent:@"README.md"];
    NSURL *readmeDst = [self.root URLByAppendingPathComponent:@"README.md"];
    if ([fm fileExistsAtPath:readmeSrc.path] && ![fm fileExistsAtPath:readmeDst.path]) {
        [fm copyItemAtURL:readmeSrc toURL:readmeDst error:nil];
    }
    return YES;
}

- (void)copyReplace:(NSURL *)src to:(NSURL *)dst {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:src.path]) return;
    [fm removeItemAtURL:dst error:nil];
    [fm copyItemAtURL:src toURL:dst error:nil];
}

- (void)copyReplaceDir:(NSURL *)src to:(NSURL *)dst {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:src.path]) return;
    [fm removeItemAtURL:dst error:nil];
    [fm copyItemAtURL:src toURL:dst error:nil];
}

#pragma mark - 完整窗口

- (void)buildFullWindow {
    NSRect rect = NSMakeRect(0, 0, 1240, 900);
    self.window = [[NSWindow alloc] initWithContentRect:rect
                                              styleMask:(NSWindowStyleMaskTitled |
                                                         NSWindowStyleMaskClosable |
                                                         NSWindowStyleMaskMiniaturizable |
                                                         NSWindowStyleMaskResizable)
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    self.window.title = kAppName;
    self.window.minSize = NSMakeSize(960, 680);
    self.window.backgroundColor = [NSColor colorWithCalibratedRed:0.02 green:0.03 blue:0.04 alpha:1];
    self.window.releasedWhenClosed = NO;
    self.window.delegate = self;
    [self.window center];

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = [WKWebsiteDataStore defaultDataStore];

    self.webView = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.webView.navigationDelegate = self;
    self.webView.UIDelegate = self;
    self.webView.allowsMagnification = YES;
    if (@available(macOS 12.0, *)) {
        self.webView.underPageBackgroundColor = [NSColor colorWithCalibratedRed:0.02 green:0.03 blue:0.04 alpha:1];
    }

    NSView *content = self.window.contentView;
    self.webView.frame = content.bounds;
    self.webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [content addSubview:self.webView];
}

- (void)showFull {
    [self.sticky hide];
    if (self.webView.URL) {
        [self.webView reloadFromOrigin];
    } else {
        [self loadIndex];
    }
    [NSApp activateIgnoringOtherApps:YES];
    [self.window makeKeyAndOrderFront:nil];
}

- (void)loadIndex {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:self.indexURL.path]) {
        [self showErrorPage:@"找不到 index.html" detail:self.indexURL.path];
        return;
    }
    [self.webView loadFileURL:self.indexURL allowingReadAccessToURL:self.root];
}

#pragma mark - 便签与菜单栏

- (void)buildSticky {
    __weak typeof(self) weakSelf = self;
    self.sticky = [[StickyPanel alloc] initWithRoot:self.root
                                           onExpand:^{
        __strong typeof(weakSelf) self = weakSelf;
        [self showFull];
    } onRefresh:^{
        __strong typeof(weakSelf) self = weakSelf;
        [self refreshAll:YES manual:YES];
    }];
    //onMessage 是 wb 通道的结构化消息入口；只用字符串的 expand/refresh 行为由 StickyPanel 自带脚本兜住
    self.sticky.onMessage = ^(id body) {
        __strong typeof(weakSelf) self = weakSelf;
        dispatch_async(dispatch_get_main_queue(), ^{
            [self handleOpsMessage:body];
        });
    };
    [self.sticky show];
}

- (void)startAlertCenter {
    __weak typeof(self) weakSelf = self;
    self.alertCenter = [[WBAlertCenter alloc] init];
    NSString *dataDir = [[self.root URLByAppendingPathComponent:@"data"] path];
    [self.alertCenter startWithDataDir:dataDir
                                onOpen:^(NSString *actionType, NSString *target, NSString *alertId) {
        __strong typeof(weakSelf) self = weakSelf;
        // 通知点击只负责把用户送回工作台； drawers 的显隐由 T3 的 sticky 页面处理
        if ([actionType isEqualToString:@"open_full"]) {
            [self showFull];
        } else {
            [self.sticky show];
        }
        (void)target;
        (void)alertId;
    } onChange:^(NSInteger total, NSInteger critical, NSString *highestSeverity) {
        __strong typeof(weakSelf) self = weakSelf;
        NSString *title = nil;
        if (total > 0) {
            title = [NSString stringWithFormat:@"%@%ld", (critical > 0 ? @"⚠︎" : @"▲"), (long)total];
        }
        if (self.statusBar) {//catches
            [self.statusBar setTitle:title];
        }
        (void)highestSeverity;
    }];
}

- (void)buildStatusBar {
    __weak typeof(self) weakSelf = self;
    self.statusBar = [[StatusBar alloc] initWithMenuBuilder:^NSMenu *{
        __strong typeof(weakSelf) self = weakSelf;
        return [self buildStatusMenu];
    }];
    [self.statusBar setTitle:nil];
}

- (void)buildMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] init];
    [appMenu addItemWithTitle:@"关于 AI 工作台" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"隐藏 AI 工作台" action:@selector(hide:) keyEquivalent:@"h"];
    [appMenu addItemWithTitle:@"退出 AI 工作台" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;
    [mainMenu addItem:appItem];

    NSMenuItem *dataItem = [[NSMenuItem alloc] init];
    NSMenu *dataMenu = [[NSMenu alloc] initWithTitle:@"数据"];
    [self addItem:dataMenu title:@"展开工作台" action:@selector(showFull) key:@"o" target:self];
    [self addItem:dataMenu title:@"刷新数据" action:@selector(refreshManual) key:@"r" target:self];
    NSMenuItem *xrayItem = [dataMenu addItemWithTitle:@"解释当前花费（X-RAY）"
                                               action:@selector(openXray)
                                        keyEquivalent:@"x"];
    xrayItem.target = self;
    xrayItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [self addItem:dataMenu title:@"连接 OneAPI…" action:@selector(connectOneAPI) key:@"" target:self];
    [dataMenu addItem:[NSMenuItem separatorItem]];
    [self addItem:dataMenu title:@"打开数据目录" action:@selector(openDataDir) key:@"" target:self];
    [self addItem:dataMenu title:@"查看采集日志" action:@selector(openCollectLog) key:@"" target:self];
    dataItem.submenu = dataMenu;
    [mainMenu addItem:dataItem];

    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"编辑"];
    [editMenu addItemWithTitle:@"撤销" action:NSSelectorFromString(@"undo:") keyEquivalent:@"z"];
    [editMenu addItemWithTitle:@"重做" action:NSSelectorFromString(@"redo:") keyEquivalent:@"Z"];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"剪切" action:NSSelectorFromString(@"cut:") keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"复制" action:NSSelectorFromString(@"copy:") keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"粘贴" action:NSSelectorFromString(@"paste:") keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"全选" action:NSSelectorFromString(@"selectAll:") keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [mainMenu addItem:editItem];

    NSMenuItem *viewItem = [[NSMenuItem alloc] init];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"视图"];
    [self addItem:viewMenu title:@"放大" action:@selector(zoomIn) key:@"+" target:self];
    [self addItem:viewMenu title:@"缩小" action:@selector(zoomOut) key:@"-" target:self];
    [self addItem:viewMenu title:@"实际大小" action:@selector(zoomReset) key:@"0" target:self];
    viewItem.submenu = viewMenu;
    [mainMenu addItem:viewItem];

    NSMenuItem *windowItem = [[NSMenuItem alloc] init];
    NSMenu *windowMenu = [[NSMenu alloc] initWithTitle:@"窗口"];
    [windowMenu addItemWithTitle:@"最小化" action:@selector(miniaturize:) keyEquivalent:@"m"];
    [windowMenu addItemWithTitle:@"缩放" action:@selector(zoom:) keyEquivalent:@""];
    windowItem.submenu = windowMenu;
    [mainMenu addItem:windowItem];

    NSApp.mainMenu = mainMenu;
    NSApp.windowsMenu = windowMenu;
}

- (NSMenu *)buildStatusMenu {
    NSMenu *menu = [[NSMenu alloc] init];
    NSMenuItem *show = [menu addItemWithTitle:(self.sticky.isVisible ? @"隐藏便签" : @"显示便签")
                                       action:@selector(toggleSticky) keyEquivalent:@""];
    show.target = self;
    NSMenuItem *expand = [menu addItemWithTitle:@"展开工作台" action:@selector(showFull) keyEquivalent:@""];
    expand.target = self;
    NSMenuItem *xray = [menu addItemWithTitle:@"解释当前花费（X-RAY）" action:@selector(openXray) keyEquivalent:@""];
    xray.target = self;
    [menu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *refresh = [menu addItemWithTitle:@"刷新数据" action:@selector(refreshManual) keyEquivalent:@"r"];
    refresh.target = self;
    NSMenuItem *connect = [menu addItemWithTitle:@"连接 OneAPI…" action:@selector(connectOneAPI) keyEquivalent:@""];
    connect.target = self;
    [menu addItem:[NSMenuItem separatorItem]];
    self.pinItem = [menu addItemWithTitle:@"便签置顶" action:@selector(togglePin) keyEquivalent:@""];
    self.pinItem.target = self;
    self.pinItem.state = self.sticky.isPinned ? NSControlStateValueOn : NSControlStateValueOff;
    self.launchItem = [menu addItemWithTitle:@"开机自启" action:@selector(toggleLaunchAtLogin) keyEquivalent:@""];
    self.launchItem.target = self;
    self.launchItem.state = [self launchAtLoginEnabled] ? NSControlStateValueOn : NSControlStateValueOff;
    [menu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *quit = [menu addItemWithTitle:@"退出 AI 工作台" action:@selector(terminate:) keyEquivalent:@"q"];
    quit.target = NSApp;
    return menu;
}

#pragma mark - 动作

- (void)refreshManual { [self refreshAll:YES manual:YES]; }

- (void)openXray {
    // 只调用 StickyPanel 的无参白名单入口；main.m 不执行任何脚本。
    [self.sticky openXray];
}

- (void)toggleSticky {
    if (self.sticky.isVisible) {
        [self.sticky hide];
    } else {
        [self.sticky show];
    }
}

- (void)togglePin {
    BOOL next = !self.sticky.isPinned;
    [self.sticky setPinned:next];
    self.pinItem.state = next ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)connectOneAPI {
    [self.sticky hide];
    __weak typeof(self) weakSelf = self;
    [self.auth connectWithCompletion:^(NSString *cookie, NSError *error) {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self) return;
        if (cookie.length > 0) {
            self.cookie = cookie;
            [self refreshAll:YES manual:YES];
            [self showFull];
            return;
        }
        [self.sticky show];
        if (error && error.code != OneAPIAuthErrorCancelled) {
            [self alert:@"连接 OneAPI 失败" detail:error.localizedDescription ?: @"请稍后重试"];
        }
    }];
}

- (void)openDataDir { [[NSWorkspace sharedWorkspace] openURL:self.root]; }

- (void)openCollectLog { [[NSWorkspace sharedWorkspace] openURL:self.logURL]; }

- (void)zoomIn { self.webView.pageZoom = MIN(2.0, self.webView.pageZoom + 0.1); }
- (void)zoomOut { self.webView.pageZoom = MAX(0.6, self.webView.pageZoom - 0.1); }
- (void)zoomReset { self.webView.pageZoom = 1.0; }

- (void)addItem:(NSMenu *)menu title:(NSString *)title action:(SEL)action key:(NSString *)key target:(id)target {
    NSMenuItem *item = [menu addItemWithTitle:title action:action keyEquivalent:key];
    item.target = target;
}

#pragma mark - Ops 消息桥（便签 → 原生）

- (void)handleOpsMessage:(id)body {
    if (![body isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *msg = (NSDictionary *)body;
    NSString *type = msg[@"type"];
    if (![type isKindOfClass:[NSString class]]) return;

    if ([type isEqualToString:@"config.patch"]) {
        [self applyConfigPatch:msg[@"patch"]];
    } else if ([type isEqualToString:@"agent.focus"]) {
        [self focusAgentWithMessage:msg];
    } else if ([type isEqualToString:@"open.full"]) {
        [self showFull];
    } else if ([type isEqualToString:@"alert.open"]) {
        [self.sticky show];
    }
}

- (void)applyConfigPatch:(id)patchObj {
    if (![patchObj isKindOfClass:[NSDictionary class]]) return;
    NSDictionary *patch = (NSDictionary *)patchObj;
    NSURL *configURL = [self.root URLByAppendingPathComponent:@"config.json"];
    NSMutableDictionary *config = [NSMutableDictionary dictionary];
    NSData *existing = [NSData dataWithContentsOfURL:configURL];
    if (existing) {
        id obj = [NSJSONSerialization JSONObjectWithData:existing options:0 error:nil];
        if ([obj isKindOfClass:[NSDictionary class]]) config = [obj mutableCopy];
    }

    id alerts = patch[@"alerts"];
    if ([alerts isKindOfClass:[NSDictionary class]]) {
        NSMutableDictionary *merged = [NSMutableDictionary dictionary];
        id current = config[@"alerts"];
        if ([current isKindOfClass:[NSDictionary class]]) [merged addEntriesFromDictionary:current];
        [merged addEntriesFromDictionary:(NSDictionary *)alerts];
        config[@"alerts"] = merged;
    }
    id refresh = patch[@"refresh_interval_minutes"];
    if (refresh) {
        NSInteger minutes = [refresh integerValue];
        if (minutes >= 1 && minutes <= 120) config[@"refresh_interval_minutes"] = @(minutes);
    }

    NSData *data = [NSJSONSerialization dataWithJSONObject:config
                                                   options:NSJSONWritingPrettyPrinted
                                                     error:nil];
    if (!data) return;
    if (![data writeToURL:configURL atomically:YES]) return;
    [[NSFileManager defaultManager] setAttributes:@{NSFilePosixPermissions: @(0600)}
                                     ofItemAtPath:configURL.path
                                            error:nil];

    [self.refreshTimer invalidate];
    [self startAutoRefresh];
}

- (void)focusAgentWithMessage:(NSDictionary *)msg {
    NSString *cwd = msg[@"cwd"];
    if (![cwd isKindOfClass:[NSString class]] || cwd.length == 0) return;
    NSString *escaped = [cwd stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"];
    escaped = [escaped stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
    NSString *source = [NSString stringWithFormat:
        @"tell application \"Terminal\"\n"
         "activate\n"
         "do script \"cd \" & quoted form of \"%@\"\n"
         "end tell", escaped];
    NSAppleScript *script = [[NSAppleScript alloc] initWithSource:source];
    NSDictionary *error = nil;
    if (![script executeAndReturnError:&error]) {
        [[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:cwd]];
    }
}

#pragma mark - 采集与刷新

- (NSString *)oneAPIBaseURLString {
    NSString *env = NSProcessInfo.processInfo.environment[@"ONEAPI_BASE_URL"];
    if (env.length > 0) {
        return env;
    }
    NSURL *configURL = [self.root URLByAppendingPathComponent:@"config.json"];
    NSData *data = [NSData dataWithContentsOfURL:configURL];
    if (!data) return @"";
    id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![obj isKindOfClass:[NSDictionary class]]) return @"";
    id oneapi = ((NSDictionary *)obj)[@"oneapi"];
    if (![oneapi isKindOfClass:[NSDictionary class]]) return @"";
    id base = ((NSDictionary *)oneapi)[@"base_url"];
    return [base isKindOfClass:[NSString class]] ? base : @"";
}

- (NSInteger)refreshIntervalMinutes {
    NSURL *configURL = [self.root URLByAppendingPathComponent:@"config.json"];
    NSData *data = [NSData dataWithContentsOfURL:configURL];
    if (!data) return 5;
    id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![obj isKindOfClass:[NSDictionary class]]) return 5;
    id value = ((NSDictionary *)obj)[@"refresh_interval_minutes"];
    if (!value) value = ((NSDictionary *)obj)[@"refreshInterval"];
    NSInteger minutes = [value integerValue];
    return (minutes >= 1 && minutes <= 120) ? minutes : 5;
}

- (void)startAutoRefresh {
    __weak typeof(self) weakSelf = self;
    NSTimeInterval interval = (NSTimeInterval)[self refreshIntervalMinutes] * 60.0;
    self.refreshTimer = [NSTimer scheduledTimerWithTimeInterval:interval repeats:YES block:^(NSTimer *timer) {
        __strong typeof(weakSelf) self = weakSelf;
        [self refreshAll:NO manual:NO];
    }];
}

- (void)refreshAll:(BOOL)reloadFull manual:(BOOL)manual {
    if (self.refreshing) return;
    self.refreshing = YES;
    __weak typeof(self) weakSelf = self;
    [self runCollector:^(BOOL ok, NSString *message) {
        __strong typeof(weakSelf) self = weakSelf;
        if (!self) return;
        self.refreshing = NO;
        [self.sticky reload];
        if (reloadFull && self.window.isVisible) {
            [self.webView reloadFromOrigin];
        }
        if (manual && !ok) {
            [self alert:@"数据采集失败" detail:message ?: @"请查看采集日志"];
        }
    }];
}

- (void)runCollector:(void (^)(BOOL, NSString *))completion {
    NSFileManager *fm = [NSFileManager defaultManager];
    if (![fm fileExistsAtPath:self.collector.path]) {
        completion(NO, [NSString stringWithFormat:@"采集脚本不存在：%@", self.collector.path]);
        return;
    }

    [fm createFileAtPath:self.logURL.path contents:nil attributes:nil];
    NSFileHandle *handle = [NSFileHandle fileHandleForWritingAtPath:self.logURL.path];

    NSTask *task = [[NSTask alloc] init];
    task.launchPath = @"/usr/bin/env";
    task.arguments = @[@"python3", self.collector.path];
    task.currentDirectoryURL = self.root;
    NSMutableDictionary *env = [[[NSProcessInfo processInfo] environment] mutableCopy];
    NSString *path = @"/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
    env[@"PATH"] = [NSString stringWithFormat:@"%@:%@", path, env[@"PATH"] ?: @""];
    env[@"PYTHONUNBUFFERED"] = @"1";
    if (self.cookie.length > 0) {
        env[@"ONEAPI_COOKIE"] = self.cookie;
    }
    task.environment = env;
    if (handle) {
        task.standardOutput = handle;
        task.standardError = handle;
    }

    @try {
        [task launch];
    } @catch (NSException *ex) {
        [handle closeFile];
        completion(NO, [NSString stringWithFormat:@"无法启动 python3：%@", ex.reason ?: @"未知错误"]);
        return;
    }

    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        [task waitUntilExit];
        [handle closeFile];
        BOOL ok = (task.terminationStatus == 0);
        NSString *message = @"";
        if (!ok) {
            NSString *log = [NSString stringWithContentsOfURL:self.logURL encoding:NSUTF8StringEncoding error:nil];
            if (log.length > 1200) log = [log substringFromIndex:log.length - 1200];
            message = log ?: @"";
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            completion(ok, message);
        });
    });
}

#pragma mark - 开机自启（LaunchAgent）

- (NSURL *)launchAgentURL {
    NSURL *dir = [NSURL fileURLWithPath:[@"~/Library/LaunchAgents" stringByExpandingTildeInPath] isDirectory:YES];
    return [dir URLByAppendingPathComponent:[kLaunchAgentLabel stringByAppendingPathExtension:@"plist"]];
}

- (BOOL)launchAtLoginEnabled {
    return [[NSFileManager defaultManager] fileExistsAtPath:self.launchAgentURL.path];
}

- (void)toggleLaunchAtLogin {
    if ([self launchAtLoginEnabled]) {
        [self disableLaunchAtLogin];
    } else {
        [self enableLaunchAtLogin];
    }
    self.launchItem.state = [self launchAtLoginEnabled] ? NSControlStateValueOn : NSControlStateValueOff;
}

- (void)enableLaunchAtLogin {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSURL *dir = [self.launchAgentURL URLByDeletingLastPathComponent];
    [fm createDirectoryAtURL:dir withIntermediateDirectories:YES attributes:nil error:nil];

    NSString *appPath = [[NSBundle mainBundle] bundlePath];
    NSString *plist = [NSString stringWithFormat:
        @"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
         "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n"
         "<plist version=\"1.0\"><dict>\n"
         "  <key>Label</key><string>%@</string>\n"
         "  <key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-a</string><string>%@</string></array>\n"
         "  <key>RunAtLoad</key><true/>\n"
         "  <key>LimitLoadToSessionType</key><string>Aqua</string>\n"
         "</dict></plist>\n",
        kLaunchAgentLabel, appPath];
    NSError *err = nil;
    if (![plist writeToURL:self.launchAgentURL atomically:YES encoding:NSUTF8StringEncoding error:&err]) {
        [self alert:@"开启开机自启失败" detail:err.localizedDescription ?: @""];
        return;
    }

    NSTask *task = [[NSTask alloc] init];
    task.launchPath = @"/bin/launchctl";
    task.arguments = @[@"bootstrap", [NSString stringWithFormat:@"gui/%d", getuid()], self.launchAgentURL.path];
    task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    task.standardError = [NSFileHandle fileHandleWithNullDevice];
    @try { [task launch]; [task waitUntilExit]; } @catch (NSException *ex) {}
}

- (void)disableLaunchAtLogin {
    NSTask *task = [[NSTask alloc] init];
    task.launchPath = @"/bin/launchctl";
    task.arguments = @[@"bootout", [NSString stringWithFormat:@"gui/%d", getuid()], self.launchAgentURL.path];
    task.standardOutput = [NSFileHandle fileHandleWithNullDevice];
    task.standardError = [NSFileHandle fileHandleWithNullDevice];
    @try { [task launch]; [task waitUntilExit]; } @catch (NSException *ex) {}
    [[NSFileManager defaultManager] removeItemAtURL:self.launchAgentURL error:nil];
}

#pragma mark - 导航拦截

- (void)windowWillClose:(NSNotification *)notification {
    [self.sticky show];
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    if (!url) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }

    if (url.isFileURL) {
        if ([url.path hasPrefix:self.root.path]) {
            decisionHandler(WKNavigationActionPolicyAllow);
        } else {
            [[NSWorkspace sharedWorkspace] openURL:url];
            decisionHandler(WKNavigationActionPolicyCancel);
        }
        return;
    }

    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"wb-expand"]) {
        [self showFull];
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"] || [scheme isEqualToString:@"mailto"]) {
        [[NSWorkspace sharedWorkspace] openURL:url];
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    decisionHandler(WKNavigationActionPolicyAllow);
}

- (WKWebView *)webView:(WKWebView *)webView
    createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
               forNavigationAction:(WKNavigationAction *)navigationAction
                    windowFeatures:(WKWindowFeatures *)windowFeatures {
    if (navigationAction.request.URL) {
        [[NSWorkspace sharedWorkspace] openURL:navigationAction.request.URL];
    }
    return nil;
}

#pragma mark - 提示

- (void)showErrorPage:(NSString *)title detail:(NSString *)detail {
    NSString *html = [NSString stringWithFormat:
        @"<!doctype html><html><head><meta charset=\"utf-8\"><style>"
         "html,body{height:100%%;margin:0;background:#05070a;color:#e9eef7;"
         "font:14px -apple-system,BlinkMacSystemFont,\"PingFang SC\",sans-serif;"
         "display:flex;align-items:center;justify-content:center}"
         ".box{max-width:520px;padding:28px;border:1px solid rgba(255,255,255,.1);"
         "border-radius:14px;background:#0b1017}h1{font-size:18px;margin:0 0 10px;color:#ffc857}"
         "p{color:#8b96a9;line-height:1.6;margin:8px 0;word-break:break-all}"
         "</style></head><body><div class=\"box\"><h1>%@</h1><p>%@</p>"
         "<p>可通过菜单「数据 → 刷新数据」重试。</p></div></body></html>",
        title, detail];
    [self.webView loadHTMLString:html baseURL:nil];
}

- (void)alert:(NSString *)title detail:(NSString *)detail {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = title;
    alert.informativeText = detail ?: @"";
    alert.alertStyle = NSAlertStyleWarning;
    [alert addButtonWithTitle:@"知道了"];
    [alert runModal];
}

- (void)showFatal:(NSString *)title detail:(NSString *)detail {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = title;
    alert.informativeText = detail ?: @"";
    alert.alertStyle = NSAlertStyleCritical;
    [alert addButtonWithTitle:@"退出"];
    [alert runModal];
    [NSApp terminate:nil];
}

@end

static AppDelegate *gDelegate = nil;

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        gDelegate = [[AppDelegate alloc] init];
        app.delegate = gDelegate;
        [app run];
    }
    return 0;
}
