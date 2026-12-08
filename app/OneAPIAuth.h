//
//  OneAPIAuth.h
//  AI 工作台
//
//  OneAPI 应用内登录：NSWindow + WKWebView 完成 SSO 登录，
//  从 WKHTTPCookieStore 取出 oneapi 域名 Cookie 拼成 Cookie 头。
//  Cookie 只在内存、0600 本地缓存与临时环境变量中流转，不写日志。
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

FOUNDATION_EXPORT NSString * const OneAPIAuthErrorDomain;

typedef NS_ENUM(NSInteger, OneAPIAuthErrorCode) {
    OneAPIAuthErrorCancelled = 1,          // 用户关闭了登录窗口
    OneAPIAuthErrorTimeout = 2,            // 登录超时
    OneAPIAuthErrorLoadFailed = 3,         // 登录页加载失败
    OneAPIAuthErrorCookieUnavailable = 4,  // 登录成功但取不到 Cookie
    OneAPIAuthErrorBusy = 5,               // 已有登录窗口在打开
};

/// `completion` 的 cookie 参数：成功为 Cookie 头（`name=value; name2=value2`），
/// 没有可用 Cookie 时为空字符串（不回调 nil，便于直接拼环境变量）。
@interface OneAPIAuth : NSObject

/// OneAPI / New API 站点根地址，例如 https://oneapi.example.com（必须带 scheme）。
@property (nonatomic, copy) NSString *baseURLString;

/// 静默读取已有 Cookie；没有则 cookie 为空字符串。不建窗口、不弹窗。
- (void)loadCookieHeaderWithCompletion:(void (^)(NSString *cookie))completion;

/// 打开登录窗口；登录成功后回调 Cookie。取消/失败回调 error（cookie 为 nil）。
/// 判定成功：当前页面在配置的站点域名下，且 /api/user/self 返回 success:true。
- (void)connectWithCompletion:(void (^)(NSString * _Nullable cookie, NSError * _Nullable error))completion;

@end

NS_ASSUME_NONNULL_END
