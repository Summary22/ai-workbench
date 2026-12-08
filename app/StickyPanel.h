//
//  StickyPanel.h
//  AI 工作台 · 桌面便签
//

//  职责：一个无边框、半透明、可拖动、位置记忆的 NSPanel + 内嵌 WKWebView。
//        不处理 Dock / 菜单栏 / 数据采集，全部由 main.m 集成。
//
//  用法（main.m）：
//      StickyPanel *sticky = [[StickyPanel alloc] initWithRoot:webRoot
//                                                     onExpand:^{ ... }
//                                                    onRefresh:^{ ... }];
//      [sticky show];
//      [sticky setPinned:YES];
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface StickyPanel : NSObject

/// root：资源根目录，加载 root/sticky.html；file:// 只放行该目录下的资源。
/// onExpand / onRefresh：双击便签、点展开/刷新链接触发，均在主线程回调。
- (instancetype)initWithRoot:(NSURL *)root
                    onExpand:(nullable void (^)(void))onExpand
                   onRefresh:(nullable void (^)(void))onRefresh;

/// 显示便签（不激活 App、不抢焦点）。
- (void)show;

/// 重新加载 sticky.html。
- (void)reload;

/// 显示便签并打开 X-RAY 默认态（白名单脚本，不接受外部输入；web 未实现时静默 no-op）。
- (void)openXray;

/// YES = 浮在其他窗口之上；NO = 贴桌面层级。状态存 NSUserDefaults，默认 YES。
- (void)setPinned:(BOOL)pinned;
- (BOOL)isPinned;

/// 转发便签页发来的所有 wb 消息（主线程回调，NSDictionary/NSString 等原样回传）。
/// 原有 @"expand"/@"refresh" 行为不变；main.m 可用它处理
/// {type:"config.patch", patch:{...}} 这类结构化消息。
@property (nonatomic, copy, nullable) void (^onMessage)(id body);

// —— 契约外的两个便利方法（菜单「显示便签」切换显隐用；不需要可忽略）——
- (void)hide;
- (BOOL)isVisible;

@end

NS_ASSUME_NONNULL_END
