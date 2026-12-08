//
//  StickyPanel.m
//  AI 工作台 · 桌面便签
//

//

#import "StickyPanel.h"

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <CoreGraphics/CoreGraphics.h>
#import <math.h>

#pragma mark - 常量

static NSString *const kWBStickyOriginXKey = @"WBStickyOriginX";
static NSString *const kWBStickyOriginYKey = @"WBStickyOriginY";
static NSString *const kWBStickyPinnedKey  = @"WBStickyPinned";

static const CGFloat kWBStickyWidth     = 960.0;
static const CGFloat kWBStickyHeight    = 720.0;
static const CGFloat kWBStickyCorner    = 20.0;
static const CGFloat kWBStickyMargin    = 24.0;
static const CGFloat kWBStickyEdgeInset = 8.0;
static const CGFloat kWBStickyDragSlop  = 4.0;

// X-RAY 原生入口只执行这一个白名单常量脚本，不接受任何外部输入。
static NSString *const kWBOpenXrayScript = @"window.WBXray && window.WBXray.open()";

// 便签页 → 原生的小桥接：兜住 href="#" / href="wb-expand" / href="wb-refresh" 这类链接。
// 只读页面本身，不改 DOM。
static NSString *const kWBBridgeScript =
    @"(function(){\n"
    "  if (window.__wbStickyBridge) return;\n"
    "  window.__wbStickyBridge = true;\n"
    "  function post(kind){\n"
    "    var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.wb;\n"
    "    if (h) h.postMessage(kind);\n"
    "  }\n"
    "  document.addEventListener('click', function(ev){\n"
    "    var el = ev.target;\n"
    "    while (el && el.tagName !== 'A') el = el.parentElement;\n"
    "    if (!el) return;\n"
    "    var href = el.getAttribute('href') || '';\n"
    "    if (href === '#' || /(^|\\/)wb-expand$/i.test(href)) { post('expand'); ev.preventDefault(); return; }\n"
    "    if (/(^|\\/)wb-refresh$/i.test(href)) { post('refresh'); ev.preventDefault(); }\n"
    "  }, true);\n"
    "})();";

#pragma mark - 脚本消息桥（弱引用，避免 userContentController 持有 self 造成环）

@protocol WBStickyScriptTarget <NSObject>
- (void)wb_handleStickyMessage:(id)message;
@end

@interface _WBWeakScriptHandler : NSObject <WKScriptMessageHandler>
@property (nonatomic, weak, nullable) id<WBStickyScriptTarget> target;
@end

@implementation _WBWeakScriptHandler

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    id<WBStickyScriptTarget> target = self.target;
    if (!target) return;
    id body = message.body;
    if (!body) return;
    if ([NSThread isMainThread]) {
        [target wb_handleStickyMessage:body];
    } else {
        dispatch_async(dispatch_get_main_queue(), ^{
            [target wb_handleStickyMessage:body];
        });
    }
}

@end

#pragma mark - 无边框面板

// 无边框 NSPanel 默认 canBecomeKeyWindow=NO；放开 key，让内嵌 WKWebView 能正常收到焦点事件。
// nonactivating 样式保证点它不会把 App 激活到前台。
// 另外 WKWebView 会吞掉 mouseDown/Dragged，movableByWindowBackground 在网页区域不生效，
// 所以这里自己做“位移超过阈值才算拖动”的判定：单击、双击、点链接都照常交给网页。
@interface _WBStickyWindow : NSPanel
@property (nonatomic, strong, nullable) NSEvent *dragDownEvent;
@property (nonatomic, assign) BOOL windowDragStarted;
@end

@implementation _WBStickyWindow

- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }

- (void)sendEvent:(NSEvent *)event {
    switch (event.type) {
        case NSEventTypeLeftMouseDown:
            self.dragDownEvent = event;
            self.windowDragStarted = NO;
            break;

        case NSEventTypeLeftMouseDragged: {
            if (self.windowDragStarted) return;
            NSEvent *down = self.dragDownEvent;
            if (!down) break;
            CGFloat dx = event.locationInWindow.x - down.locationInWindow.x;
            CGFloat dy = event.locationInWindow.y - down.locationInWindow.y;
            if (hypot(dx, dy) < kWBStickyDragSlop) break;
            self.windowDragStarted = YES;
            [self performWindowDragWithEvent:down];
            return;
        }

        case NSEventTypeLeftMouseUp:
            if (self.windowDragStarted) {
                self.dragDownEvent = nil;
                self.windowDragStarted = NO;
                return;
            }
            self.dragDownEvent = nil;
            break;

        default:
            break;
    }
    [super sendEvent:event];
}

@end

#pragma mark - StickyPanel

@interface StickyPanel () <WKNavigationDelegate, WBStickyScriptTarget>
@property (nonatomic, copy) NSURL *root;
@property (nonatomic, copy, nullable) void (^onExpand)(void);
@property (nonatomic, copy, nullable) void (^onRefresh)(void);
@property (nonatomic, strong, nullable) _WBStickyWindow *panel;
@property (nonatomic, strong, nullable) WKWebView *webView;
@property (nonatomic, strong, nullable) _WBWeakScriptHandler *scriptHandler;
@property (nonatomic, assign, getter=isPinned) BOOL pinned;
@property (nonatomic, strong, nullable) id clickMonitor;
@property (nonatomic, strong, nullable) id moveObserver;
@property (nonatomic, assign) BOOL pendingOpenXray;
@end

@implementation StickyPanel

#pragma mark 生命周期

- (instancetype)initWithRoot:(NSURL *)root
                    onExpand:(void (^)(void))onExpand
                   onRefresh:(void (^)(void))onRefresh {
    self = [super init];
    if (!self) return nil;
    _root = [root copy];
    _onExpand = [onExpand copy];
    _onRefresh = [onRefresh copy];

    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    id saved = [defaults objectForKey:kWBStickyPinnedKey];
    _pinned = saved ? [defaults boolForKey:kWBStickyPinnedKey] : YES;
    return self;
}

- (void)dealloc {
    if (_clickMonitor) {
        [NSEvent removeMonitor:_clickMonitor];
        _clickMonitor = nil;
    }
    if (_moveObserver) {
        [[NSNotificationCenter defaultCenter] removeObserver:_moveObserver];
        _moveObserver = nil;
    }
    [_webView.configuration.userContentController removeScriptMessageHandlerForName:@"wb"];
}

#pragma mark 公开接口

- (void)show {
    [self wb_onMain:^{
        _WBStickyWindow *panel = [self wb_ensurePanel];
        if (![self wb_frameIsReachable:panel.frame]) {
            [panel setFrame:[self wb_defaultFrame] display:YES];
            [self wb_savePosition];
        }
        [self wb_applyLevel];
        [panel orderFrontRegardless];
    }];
}

- (void)hide {
    [self wb_onMain:^{
        [self.panel orderOut:nil];
    }];
}

- (BOOL)isVisible {
    return self.panel.isVisible;
}

- (void)reload {
    [self wb_onMain:^{
        [self wb_ensurePanel];
        // file:// 下脚本会被强缓存，普通 reload 读不到新生成的 workbench-data.js
        if (self.webView.URL) {
            [self.webView reloadFromOrigin];
        } else {
            [self wb_loadStickyPage];
        }
    }];
}

// 原生入口：显示便签并打开 X-RAY 默认态。
// 只执行白名单常量脚本；页面没有 WBXray（未接入/尚未加载完）时静默 no-op。
- (void)openXray {
    [self wb_onMain:^{
        [self show];
        // 首次调用时页面可能还在加载：等 didFinishNavigation 再执行，避免静默丢失。
        if (!self.webView.URL || self.webView.isLoading) {
            self.pendingOpenXray = YES;
            return;
        }
        [self wb_runOpenXrayScript];
    }];
}

- (void)wb_runOpenXrayScript {
    [self.webView evaluateJavaScript:kWBOpenXrayScript
                   completionHandler:^(id result, NSError *error) {
        // 故意不弹窗、不落日志：入口失败不应影响主流程。
    }];
}

- (void)setPinned:(BOOL)pinned {
    [self wb_onMain:^{
        self->_pinned = pinned;   // 直接写 ivar：属性 setter 就是本方法，避免自递归
        [[NSUserDefaults standardUserDefaults] setBool:pinned forKey:kWBStickyPinnedKey];
        [self wb_applyLevel];
    }];
}

#pragma mark 面板构建

- (void)wb_onMain:(dispatch_block_t)block {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_async(dispatch_get_main_queue(), block);
    }
}

- (nullable _WBStickyWindow *)wb_ensurePanel {
    if (![NSThread isMainThread]) return self.panel;
    if (self.panel) return self.panel;

    NSRect frame = [self wb_restoredFrame];
    _WBStickyWindow *panel = [[_WBStickyWindow alloc] initWithContentRect:frame
                                                               styleMask:(NSWindowStyleMaskBorderless |
                                                                          NSWindowStyleMaskNonactivatingPanel)
                                                                 backing:NSBackingStoreBuffered
                                                                   defer:NO];
    panel.title = @"AI 工作台便签";
    panel.opaque = NO;
    panel.backgroundColor = [NSColor clearColor];
    panel.hasShadow = YES;
    panel.movableByWindowBackground = YES;
    panel.hidesOnDeactivate = NO;
    panel.releasedWhenClosed = NO;
    panel.becomesKeyOnlyIfNeeded = YES;
    panel.animationBehavior = NSWindowAnimationBehaviorNone;
    panel.collectionBehavior = (NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorFullScreenAuxiliary |
                                NSWindowCollectionBehaviorStationary);

    // 圆角 + 半透明深色底；深色固定，和 REFACTOR §1 的视觉一致
    NSView *content = panel.contentView;
    content.wantsLayer = YES;
    content.layer.cornerRadius = kWBStickyCorner;
    content.layer.masksToBounds = YES;
    content.layer.backgroundColor = [NSColor colorWithSRGBRed:0.02 green:0.03 blue:0.04 alpha:0.88].CGColor;

    NSVisualEffectView *blur = [[NSVisualEffectView alloc] initWithFrame:content.bounds];
    blur.material = NSVisualEffectMaterialHUDWindow;
    blur.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    blur.state = NSVisualEffectStateActive;
    blur.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    blur.wantsLayer = YES;
    blur.layer.cornerRadius = kWBStickyCorner;
    blur.layer.masksToBounds = YES;
    [content addSubview:blur];

    WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
    config.websiteDataStore = [WKWebsiteDataStore defaultDataStore];

    _WBWeakScriptHandler *handler = [[_WBWeakScriptHandler alloc] init];
    handler.target = self;
    self.scriptHandler = handler;
    [config.userContentController addScriptMessageHandler:handler name:@"wb"];
    [config.userContentController addUserScript:
        [[WKUserScript alloc] initWithSource:kWBBridgeScript
                              injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                           forMainFrameOnly:YES]];

    WKWebView *webView = [[WKWebView alloc] initWithFrame:content.bounds configuration:config];
    webView.navigationDelegate = self;
    webView.allowsMagnification = NO;
    webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    if (@available(macOS 12.0, *)) {
        webView.underPageBackgroundColor = [NSColor clearColor];
    }
    [content addSubview:webView];

    self.panel = panel;
    self.webView = webView;

    // 位置记忆：任何移动都写回 NSUserDefaults（只在内存里，系统择机落盘）
    __weak typeof(self) weakSelf = self;
    self.moveObserver = [[NSNotificationCenter defaultCenter]
        addObserverForName:NSWindowDidMoveNotification
                    object:panel
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification *note) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        [strongSelf wb_savePosition];
    }];

    // 双击便签 → 展开（只观察、不消费事件，网页里的单击/双击照常工作）
    self.clickMonitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown
                                                             handler:^NSEvent *(NSEvent *event) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (strongSelf && event.window == strongSelf.panel && event.clickCount == 2) {
            [strongSelf wb_invokeExpand];
        }
        return event;
    }];

    [self wb_applyLevel];
    [self wb_loadStickyPage];
    return panel;
}

- (void)wb_applyLevel {
    _WBStickyWindow *panel = self.panel;
    if (!panel) return;

    if (self.pinned) {
        panel.level = NSFloatingWindowLevel;
    } else {
        // 贴桌面：和桌面图标同层之下，仍可点击（Übersicht 同款做法）
        panel.level = (NSWindowLevel)CGWindowLevelForKey(kCGDesktopWindowLevelKey);
    }
    panel.ignoresMouseEvents = NO;
    panel.hidesOnDeactivate = NO;
    panel.collectionBehavior = (NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorFullScreenAuxiliary |
                                NSWindowCollectionBehaviorIgnoresCycle);

    if (panel.isVisible) [panel orderFrontRegardless];
}

#pragma mark 页面

- (void)wb_loadStickyPage {
    WKWebView *webView = self.webView;
    if (!webView || !self.root) return;

    NSURL *url = [self.root URLByAppendingPathComponent:@"sticky.html"];
    if ([[NSFileManager defaultManager] fileExistsAtPath:url.path]) {
        [webView loadFileURL:url allowingReadAccessToURL:self.root];
    } else {
        [webView loadHTMLString:[self wb_missingPageHTML] baseURL:nil];
    }
}

- (NSString *)wb_missingPageHTML {
    return @"<!doctype html><html><head><meta charset=\"utf-8\"><style>"
        "html,body{height:100%;margin:0;background:transparent;color:#e9eef7;"
        "font:13px -apple-system,BlinkMacSystemFont,\"PingFang SC\",sans-serif;"
        "display:flex;align-items:center;justify-content:center;text-align:center}"
        ".box{padding:18px}h1{font-size:14px;margin:0 0 8px;color:#ffc857}"
        "p{color:#8b96a9;font-size:12px;line-height:1.6;margin:0}"
        "</style></head><body><div class=\"box\"><h1>便签页缺失</h1>"
        "<p>未找到 sticky.html，请检查应用资源。</p></div></body></html>";
}

#pragma mark 位置

- (NSRect)wb_restoredFrame {
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    if ([defaults objectForKey:kWBStickyOriginXKey] != nil &&
        [defaults objectForKey:kWBStickyOriginYKey] != nil) {
        NSRect frame = NSMakeRect([defaults doubleForKey:kWBStickyOriginXKey],
                                  [defaults doubleForKey:kWBStickyOriginYKey],
                                  kWBStickyWidth, kWBStickyHeight);
        if ([self wb_frameIsReachable:frame]) return [self wb_clampedFrame:frame];
    }
    return [self wb_defaultFrame];
}

- (NSRect)wb_defaultFrame {
    NSScreen *screen = [NSScreen mainScreen] ?: [NSScreen screens].firstObject;
    NSRect visible = screen ? screen.visibleFrame : NSMakeRect(0, 0, 1440, 900);
    if (visible.size.width <= 0 || visible.size.height <= 0) {
        visible = NSMakeRect(0, 0, 1440, 900);
    }
    CGFloat x = NSMaxX(visible) - kWBStickyWidth - kWBStickyMargin;
    CGFloat y = NSMaxY(visible) - kWBStickyHeight - kWBStickyMargin;
    return [self wb_clampedFrame:NSMakeRect(x, y, kWBStickyWidth, kWBStickyHeight)];
}

- (BOOL)wb_frameIsReachable:(NSRect)frame {
    NSPoint center = NSMakePoint(NSMidX(frame), NSMidY(frame));
    for (NSScreen *screen in [NSScreen screens]) {
        if (NSPointInRect(center, screen.visibleFrame)) return YES;
    }
    return NO;
}

- (NSRect)wb_clampedFrame:(NSRect)frame {
    NSPoint center = NSMakePoint(NSMidX(frame), NSMidY(frame));
    for (NSScreen *screen in [NSScreen screens]) {
        NSRect visible = screen.visibleFrame;
        if (!NSPointInRect(center, visible)) continue;

        CGFloat minX = NSMinX(visible) + kWBStickyEdgeInset;
        CGFloat maxX = NSMaxX(visible) - frame.size.width - kWBStickyEdgeInset;
        CGFloat minY = NSMinY(visible) + kWBStickyEdgeInset;
        CGFloat maxY = NSMaxY(visible) - frame.size.height - kWBStickyEdgeInset;

        CGFloat x = (maxX < minX) ? minX : MIN(MAX(NSMinX(frame), minX), maxX);
        CGFloat y = (maxY < minY) ? minY : MIN(MAX(NSMinY(frame), minY), maxY);
        frame.origin = NSMakePoint(x, y);
        return frame;
    }
    return frame;
}

- (void)wb_savePosition {
    NSWindow *panel = self.panel;
    if (!panel) return;
    NSRect frame = panel.frame;
    if (![self wb_frameIsReachable:frame]) return;
    NSUserDefaults *defaults = [NSUserDefaults standardUserDefaults];
    [defaults setDouble:NSMinX(frame) forKey:kWBStickyOriginXKey];
    [defaults setDouble:NSMinY(frame) forKey:kWBStickyOriginYKey];
}

#pragma mark 回调

- (void)wb_invokeExpand {
    void (^block)(void) = self.onExpand;
    if (block) block();
}

- (void)wb_invokeRefresh {
    void (^block)(void) = self.onRefresh;
    if (block) block();
}

- (void)wb_handleStickyMessage:(id)message {
    if ([message isKindOfClass:[NSString class]]) {
        NSString *lower = [(NSString *)message lowercaseString];
        if ([lower isEqualToString:@"expand"]) {
            [self wb_invokeExpand];
        } else if ([lower isEqualToString:@"refresh"]) {
            [self wb_invokeRefresh];
        }
    }

    // 其余消息（如 {type:"config.patch", patch:{...}}）原样交给 main.m
    void (^handler)(id) = self.onMessage;
    if (handler) handler(message);
}

#pragma mark WKNavigationDelegate

- (BOOL)wb_handleStickyURL:(NSURL *)url {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    NSString *host = url.host.lowercaseString;
    NSString *fragment = url.fragment.lowercaseString;
    NSString *last = url.lastPathComponent.lowercaseString;

    if ([scheme isEqualToString:@"wb-expand"] || [host isEqualToString:@"wb-expand"] ||
        [fragment isEqualToString:@"wb-expand"] || [last isEqualToString:@"wb-expand"]) {
        [self wb_invokeExpand];
        return YES;
    }
    if ([scheme isEqualToString:@"wb-refresh"] || [host isEqualToString:@"wb-refresh"] ||
        [fragment isEqualToString:@"wb-refresh"] || [last isEqualToString:@"wb-refresh"]) {
        [self wb_invokeRefresh];
        return YES;
    }
    return NO;
}

- (void)webView:(WKWebView *)webView
    decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
                    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    if ([self wb_handleStickyURL:navigationAction.request.URL]) {
        decisionHandler(WKNavigationActionPolicyCancel);
        return;
    }
    decisionHandler(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (!self.pendingOpenXray) return;
    self.pendingOpenXray = NO;
    [self wb_runOpenXrayScript];
}

- (void)webView:(WKWebView *)webView
    didFailNavigation:(WKNavigation *)navigation
            withError:(NSError *)error {
    self.pendingOpenXray = NO;
}

- (void)webView:(WKWebView *)webView
    didFailProvisionalNavigation:(WKNavigation *)navigation
                       withError:(NSError *)error {
    self.pendingOpenXray = NO;
}

@end
