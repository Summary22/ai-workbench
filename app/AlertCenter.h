//
//  AlertCenter.h
//  AI 工作台 · P0 告警通知与菜单栏角标
//

//  职责：只读 data/alerts.json，负责「何时通知」与「角标状态」；
//        不碰 StatusBar / StickyPanel / main.m / Info.plist / build.sh。
//
//  用法（main.m，建议在 applicationWillFinishLaunching 或 didFinishLaunching 里）：
//      _alerts = [[WBAlertCenter alloc] init];
//      [_alerts startWithDataDir:dataDirPath
//                          onOpen:^(NSString *actionType, NSString *target, NSString *alertId) {
//          // 显示便签，并按 actionType/target 路由（open_settings/open_full/open_agents/refresh）
//      } onChange:^(NSInteger total, NSInteger critical, NSString *highestSeverity) {
//          // 更新菜单栏角标：total；critical>0 用红色；highestSeverity 可为
//          // @"none" / @"info" / @"warn" / @"critical"
//      }];
//
//  语义（与 TASKS-P0.md 及 2026-12-02 锁定的 6 点口径一致）：
//  - 只对 severity=critical|warn 且 isNew=true 的告警发系统通知；
//  - 启动时把文件里已有的 id+fingerprint 记为已通知基线，启动前的旧告警不补弹；
//  - 告警消失后再出现（isNew=true, 同 id+fingerprint）会再次通知；
//  - 目录 vnode 监听 + 30s 轮询双保险；文件不存在视为 0 条；解析失败保留上次状态、
//    不清零、不弹、日志只打一次；
//  - 非 .app bundle 或用户拒绝通知授权时：降级为只更新角标，只打一条日志。
//
//  线程：start/stop 及属性读取均在主线程调用；回调也都在主线程。
//

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// 点击通知后的回调。actionType 取 alerts.json 的 action.type（缺省 @"none"）；
/// target 取 action.target（缺省 @""）；alertId 为告警 id（main.m 可忽略）。
typedef void (^WBAlertOpenHandler)(NSString *actionType, NSString *target, NSString *alertId);

/// 角标变更回调：total = alerts 数量（含 info），critical = critical 数量，
/// highestSeverity = @"none" / @"info" / @"warn" / @"critical"。
typedef void (^WBAlertChangeHandler)(NSInteger total, NSInteger critical, NSString *highestSeverity);

@interface WBAlertCenter : NSObject

/// dataDir：`Application Support/AI 工作台/data` 的路径（内部拼 alerts.json）。
/// 重复调用会先 stop 再重新开始；start 会立即回调一次 onChange。
- (void)startWithDataDir:(NSString *)dataDir
                  onOpen:(nullable WBAlertOpenHandler)open
                onChange:(nullable WBAlertChangeHandler)change;

/// 停止监听并卸载通知代理；可重复调用。
- (void)stop;

/// 当前状态（主线程读取）。
@property (nonatomic, readonly) NSInteger alertCount;      // 全部告警数（含 info）
@property (nonatomic, readonly) NSInteger criticalCount;
@property (nonatomic, readonly, copy) NSString *highestSeverity; // none/info/warn/critical

#ifdef WBALERT_TESTING
/// 仅自测/只读验收使用：把「应发的系统通知」改投到 sink（不触碰通知中心）。
/// 传 nil 恢复正常投递。生产构建不声明此方法。
- (void)wb_debugSetNotificationSink:(nullable void (^)(NSDictionary *alert))sink;
#endif

@end

NS_ASSUME_NONNULL_END
