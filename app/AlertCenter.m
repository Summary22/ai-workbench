//
//  AlertCenter.m
//  AI 工作台 · P0 告警通知与菜单栏角标
//

//

#import "AlertCenter.h"

#import <Foundation/Foundation.h>
#import <UserNotifications/UserNotifications.h>
#import <dispatch/dispatch.h>
#import <fcntl.h>
#import <unistd.h>

#pragma mark - 常量与工具

static const NSTimeInterval kWBAlertPollInterval   = 30.0;
static const NSTimeInterval kWBAlertWatchDebounce  = 0.25;
static const NSUInteger     kWBAlertPendingLimit   = 20;

typedef NS_ENUM(NSInteger, WBAlertFileState) {
    WBAlertFileStateOK = 0,
    WBAlertFileStateMissing,
    WBAlertFileStateInvalid,
};

static NSInteger WBAlertSeverityRank(NSString *severity) {
    if ([severity isEqualToString:@"critical"]) return 3;
    if ([severity isEqualToString:@"warn"]) return 2;
    if ([severity isEqualToString:@"info"]) return 1;
    return 0;
}

static NSString *WBAlertSeverityName(NSInteger rank) {
    switch (rank) {
        case 3:  return @"critical";
        case 2:  return @"warn";
        case 1:  return @"info";
        default: return @"none";
    }
}

#pragma mark - WBAlertCenter

@interface WBAlertCenter () <UNUserNotificationCenterDelegate>
@property (nonatomic, copy, nullable) NSString *dataDir;
@property (nonatomic, copy, nullable) WBAlertOpenHandler openHandler;
@property (nonatomic, copy, nullable) WBAlertChangeHandler changeHandler;

// 轮询 / 目录监听
@property (nonatomic, strong, nullable) dispatch_source_t pollTimer;
@property (nonatomic, strong, nullable) dispatch_source_t vnodeSource;
@property (nonatomic, assign) int vnodeFD;
@property (nonatomic, assign) BOOL refreshScheduled;

// 告警去重基线：已出现过的 "id|fingerprint"
@property (nonatomic, strong) NSMutableSet<NSString *> *previousKeys;

// 对外状态
@property (nonatomic, assign) NSInteger alertCount;
@property (nonatomic, assign) NSInteger criticalCount;
@property (nonatomic, copy) NSString *highestSeverity;

// 通知
@property (nonatomic, assign) BOOL notificationsUsable;     // 是否可能发通知（.app bundle）
@property (nonatomic, assign) BOOL authorizationResolved;   // 授权结果是否已回来
@property (nonatomic, assign) BOOL notificationsAllowed;
@property (nonatomic, assign) BOOL loggedDegrade;
@property (nonatomic, assign) BOOL loggedParseError;
@property (nonatomic, strong) NSMutableArray<NSDictionary *> *pendingNotifications;

// 仅自测：把应发通知改投到 sink
@property (nonatomic, copy, nullable) void (^notificationSink)(NSDictionary *alert);
@end

@implementation WBAlertCenter

#pragma mark 生命周期

- (instancetype)init {
    self = [super init];
    if (!self) return nil;
    _vnodeFD = -1;
    _highestSeverity = @"none";
    _previousKeys = [NSMutableSet set];
    _pendingNotifications = [NSMutableArray array];
    return self;
}

- (void)dealloc {
    // 不能调用 stop（其内部有主线程断言且会触碰通知中心），只做资源回收
    [self wb_cancelSources];
}

- (void)startWithDataDir:(NSString *)dataDir
                  onOpen:(WBAlertOpenHandler)open
                onChange:(WBAlertChangeHandler)change {
    NSAssert([NSThread isMainThread], @"WBAlertCenter 必须在主线程 start");

    [self stop];

    self.dataDir = dataDir;
    self.openHandler = open;
    self.changeHandler = change;
    self.alertCount = 0;
    self.criticalCount = 0;
    self.highestSeverity = @"none";
    self.previousKeys = [NSMutableSet set];
    self.loggedParseError = NO;

    [self wb_setupNotifications];
    [self wb_refresh:YES];          // 读当前文件并建立已通知基线，不补弹旧告警
    [self wb_armDirectoryWatch];
    [self wb_armPollTimer];
}

- (void)stop {
    NSAssert([NSThread isMainThread], @"WBAlertCenter 必须在主线程 stop");

    [self wb_cancelSources];
    [self wb_detachNotificationDelegate];

    self.notificationsUsable = NO;
    self.authorizationResolved = NO;
    self.notificationsAllowed = NO;
    self.loggedDegrade = NO;
    [self.pendingNotifications removeAllObjects];
    self.refreshScheduled = NO;
    self.dataDir = nil;
    self.openHandler = nil;
    self.changeHandler = nil;
}

#pragma mark 定时轮询与目录监听

- (void)wb_armPollTimer {
    if (self.pollTimer) return;

    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0,
                                                     dispatch_get_main_queue());
    dispatch_source_set_timer(timer,
                              dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kWBAlertPollInterval * NSEC_PER_SEC)),
                              (uint64_t)(kWBAlertPollInterval * NSEC_PER_SEC),
                              (uint64_t)(1.0 * NSEC_PER_SEC));

    __weak typeof(self) weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        [strongSelf wb_refresh:NO];
        [strongSelf wb_armDirectoryWatch];   // 目录后出现时自动补挂
    });

    self.pollTimer = timer;
    dispatch_resume(timer);
}

// 监听目录而不是文件：collector 原子写是 rename 替换，盯文件 inode 会失效。
- (void)wb_armDirectoryWatch {
    if (self.vnodeSource || self.dataDir.length == 0) return;
    if (![[NSFileManager defaultManager] fileExistsAtPath:self.dataDir]) return;

    int fd = open(self.dataDir.fileSystemRepresentation, O_EVTONLY);
    if (fd < 0) return;

    dispatch_source_t source = dispatch_source_create(
        DISPATCH_SOURCE_TYPE_VNODE,
        (uintptr_t)fd,
        (DISPATCH_VNODE_WRITE | DISPATCH_VNODE_EXTEND | DISPATCH_VNODE_RENAME |
         DISPATCH_VNODE_DELETE | DISPATCH_VNODE_REVOKE),
        dispatch_get_main_queue());
    if (!source) {
        close(fd);
        return;
    }

    __weak typeof(self) weakSelf = self;
    __weak dispatch_source_t weakSource = source;
    dispatch_source_set_event_handler(source, ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        dispatch_source_t src = weakSource;
        unsigned long flags = src ? dispatch_source_get_data(src) : 0;
        [strongSelf wb_handleVnodeFlags:flags];
    });

    self.vnodeSource = source;
    self.vnodeFD = fd;
    dispatch_resume(source);
}

- (void)wb_handleVnodeFlags:(unsigned long)flags {
    if (flags & (DISPATCH_VNODE_DELETE | DISPATCH_VNODE_REVOKE)) {
        [self wb_teardownWatch];
    } else if (self.dataDir.length == 0 ||
               ![[NSFileManager defaultManager] fileExistsAtPath:self.dataDir]) {
        [self wb_teardownWatch];
    }
    [self wb_scheduleRefresh];
}

- (void)wb_teardownWatch {
    if (self.vnodeSource) {
        dispatch_source_cancel(self.vnodeSource);
        self.vnodeSource = nil;
    }
    if (self.vnodeFD >= 0) {
        close(self.vnodeFD);
        self.vnodeFD = -1;
    }
}

- (void)wb_cancelSources {
    if (self.pollTimer) {
        dispatch_source_cancel(self.pollTimer);
        self.pollTimer = nil;
    }
    [self wb_teardownWatch];
}

// 文件事件可能连发（每次写 .tmp 再 rename），250ms 内合并成一次读取。
- (void)wb_scheduleRefresh {
    if (self.refreshScheduled) return;
    self.refreshScheduled = YES;

    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kWBAlertWatchDebounce * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) return;
        strongSelf.refreshScheduled = NO;
        [strongSelf wb_refresh:NO];
        [strongSelf wb_armDirectoryWatch];
    });
}

#pragma mark 读取与状态

- (WBAlertFileState)wb_loadAlertsDoc:(NSDictionary * _Nullable * _Nullable)outDoc {
    if (outDoc) *outDoc = nil;
    if (self.dataDir.length == 0) return WBAlertFileStateMissing;

    NSString *path = [self.dataDir stringByAppendingPathComponent:@"alerts.json"];
    if (![[NSFileManager defaultManager] fileExistsAtPath:path]) return WBAlertFileStateMissing;

    NSData *data = [NSData dataWithContentsOfFile:path];
    if (!data) return WBAlertFileStateInvalid;

    NSError *error = nil;
    id object = [NSJSONSerialization JSONObjectWithData:data options:0 error:&error];
    if (![object isKindOfClass:[NSDictionary class]]) return WBAlertFileStateInvalid;

    NSDictionary *doc = (NSDictionary *)object;
    if (![doc[@"alerts"] isKindOfClass:[NSArray class]]) return WBAlertFileStateInvalid;

    if (outDoc) *outDoc = doc;
    return WBAlertFileStateOK;
}

- (void)wb_refresh:(BOOL)initial {
    if (self.dataDir.length == 0) return;

    NSDictionary *doc = nil;
    WBAlertFileState state = [self wb_loadAlertsDoc:&doc];

    if (state == WBAlertFileStateInvalid) {
        if (!self.loggedParseError) {
            self.loggedParseError = YES;
            NSLog(@"[AlertCenter] alerts.json 解析失败，保留上次状态并继续等待下一次写入");
        }
        if (initial) [self wb_publishTotal:0 critical:0 highest:@"none" force:YES];
        return;
    }
    self.loggedParseError = NO;

    if (state == WBAlertFileStateMissing) {
        // 文件不存在视为 0 条：采集器尚未产出时不该报警，也不该保留旧角标。
        [self.previousKeys removeAllObjects];
        [self wb_publishTotal:0 critical:0 highest:@"none" force:initial];
        return;
    }

    [self wb_applyAlerts:doc[@"alerts"] initial:initial];
}

- (void)wb_applyAlerts:(NSArray *)alerts initial:(BOOL)initial {
    NSMutableSet<NSString *> *currentKeys = [NSMutableSet set];
    NSMutableArray<NSDictionary *> *notifiable = [NSMutableArray array];

    NSInteger total = 0;
    NSInteger critical = 0;
    NSInteger highestRank = 0;

    for (id item in alerts) {
        if (![item isKindOfClass:[NSDictionary class]]) continue;
        NSDictionary *alert = (NSDictionary *)item;

        NSString *alertId = [self wb_string:alert[@"id"]];
        if (alertId.length == 0) continue;

        NSString *severity = [self wb_string:alert[@"severity"]];
        if (severity.length == 0) severity = @"info";
        NSString *fingerprint = [self wb_string:alert[@"fingerprint"]];
        NSString *key = [NSString stringWithFormat:@"%@|%@", alertId, fingerprint ?: @""];

        [currentKeys addObject:key];
        total++;
        if ([severity isEqualToString:@"critical"]) critical++;
        NSInteger rank = WBAlertSeverityRank(severity);
        if (rank > highestRank) highestRank = rank;

        id isNewValue = alert[@"isNew"];
        BOOL isNew = [isNewValue respondsToSelector:@selector(boolValue)] ? [isNewValue boolValue] : NO;

        BOOL notifiableSeverity = ([severity isEqualToString:@"critical"] ||
                                   [severity isEqualToString:@"warn"]);
        if (!initial && isNew && notifiableSeverity &&
            ![self.previousKeys containsObject:key]) {
            [notifiable addObject:alert];
        }
    }

    [self wb_publishTotal:total
                 critical:critical
                  highest:WBAlertSeverityName(highestRank)
                    force:initial];
    self.previousKeys = currentKeys;

    for (NSDictionary *alert in notifiable) {
        [self wb_postNotificationForAlert:alert];
    }
}

- (void)wb_publishTotal:(NSInteger)total
               critical:(NSInteger)critical
                highest:(NSString *)highest
                  force:(BOOL)force {
    NSString *highestValue = highest ?: @"none";
    BOOL changed = force ||
                   (total != self.alertCount) ||
                   (critical != self.criticalCount) ||
                   ![highestValue isEqualToString:self.highestSeverity];

    self.alertCount = total;
    self.criticalCount = critical;
    self.highestSeverity = highestValue;

    if (!changed) return;
    WBAlertChangeHandler handler = self.changeHandler;
    if (handler) handler(total, critical, highestValue);
}

- (nullable NSString *)wb_string:(id)value {
    return [value isKindOfClass:[NSString class]] ? (NSString *)value : nil;
}

#pragma mark 通知

- (void)wb_setupNotifications {
    if (self.notificationsUsable) return;

    // UNUserNotificationCenter 要求进程有 bundle identifier；裸 CLI / 测试 harness 直接降级。
    NSString *bundleId = [NSBundle mainBundle].bundleIdentifier;
    if (bundleId.length == 0) {
        [self wb_logDegrade:@"非 .app bundle，系统通知降级为仅角标"];
        return;
    }

    @try {
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        center.delegate = self;
        self.notificationsUsable = YES;

        __weak typeof(self) weakSelf = self;
        [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
                              completionHandler:^(BOOL granted, NSError *error) {
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                strongSelf.authorizationResolved = YES;
                strongSelf.notificationsAllowed = granted;
                if (!granted) {
                    [strongSelf wb_logDegrade:@"系统通知未授权，仅更新角标"];
                } else {
                    [strongSelf wb_flushPendingNotifications];
                }
            });
        }];
    } @catch (NSException *exception) {
        self.notificationsUsable = NO;
        [self wb_logDegrade:@"通知中心不可用，仅更新角标"];
    }
}

- (void)wb_postNotificationForAlert:(NSDictionary *)alert {
    if (self.notificationSink) {
        // 自测钩子：不触碰系统通知中心
        self.notificationSink(alert);
        return;
    }
    if (!self.notificationsUsable) return;

    if (!self.authorizationResolved) {
        // 首次启动授权弹窗尚未返回：先缓存，授权通过后补发。
        if (self.pendingNotifications.count < kWBAlertPendingLimit) {
            [self.pendingNotifications addObject:alert];
        }
        return;
    }
    if (!self.notificationsAllowed) return;

    [self wb_deliverNotificationForAlert:alert];
}

- (void)wb_flushPendingNotifications {
    if (!self.notificationsAllowed) {
        [self.pendingNotifications removeAllObjects];
        return;
    }
    NSArray<NSDictionary *> *pending = [self.pendingNotifications copy];
    [self.pendingNotifications removeAllObjects];
    for (NSDictionary *alert in pending) {
        [self wb_deliverNotificationForAlert:alert];
    }
}

- (void)wb_deliverNotificationForAlert:(NSDictionary *)alert {
    if (!self.notificationsUsable || !self.notificationsAllowed) return;

    NSString *alertId = [self wb_string:alert[@"id"]] ?: @"";
    NSString *severity = [self wb_string:alert[@"severity"]] ?: @"warn";
    NSString *title = [self wb_string:alert[@"title"]];
    NSString *detail = [self wb_string:alert[@"detail"]];
    NSString *fingerprint = [self wb_string:alert[@"fingerprint"]] ?: @"";
    NSString *firstSeen = [self wb_string:alert[@"firstSeen"]] ?: @"0";

    NSString *actionType = @"none";
    NSString *actionTarget = @"";
    id action = alert[@"action"];
    if ([action isKindOfClass:[NSDictionary class]]) {
        NSString *type = [self wb_string:((NSDictionary *)action)[@"type"]];
        NSString *target = [self wb_string:((NSDictionary *)action)[@"target"]];
        if (type.length > 0) actionType = type;
        if (target.length > 0) actionTarget = target;
    }

    UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
    content.title = title.length > 0 ? title : @"AI 工作台告警";
    content.body = detail.length > 0 ? detail : content.title;
    content.sound = [UNNotificationSound defaultSound];
    if (alertId.length > 0) content.threadIdentifier = alertId;
    content.userInfo = @{
        @"id": alertId,
        @"severity": severity,
        @"fingerprint": fingerprint,
        @"firstSeen": firstSeen,
        @"actionType": actionType,
        @"target": actionTarget,
    };

    // firstSeen 进 identifier：告警消失后以同 fingerprint 重现时不会被系统当成同一条吞掉。
    NSString *identifier = [NSString stringWithFormat:@"wb-alert-%@-%@",
                            alertId.length > 0 ? alertId : @"unknown", firstSeen];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:identifier
                                                                         content:content
                                                                         trigger:nil];

    __weak typeof(self) weakSelf = self;
    [[UNUserNotificationCenter currentNotificationCenter]
        addNotificationRequest:request
         withCompletionHandler:^(NSError *error) {
        if (!error) return;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf.loggedDegrade) return;
        strongSelf.loggedDegrade = YES;
        NSLog(@"[AlertCenter] 通知投递失败，后续静默降级为仅角标：%@",
              error.localizedDescription ?: @"unknown");
    }];
}

- (void)wb_detachNotificationDelegate {
    if (!self.notificationsUsable) return;
    @try {
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        if (center.delegate == (id<UNUserNotificationCenterDelegate>)self) {
            center.delegate = nil;
        }
    } @catch (NSException *exception) {
        // 忽略：进程退出阶段通知中心不可用时不应影响 stop。
    }
}

- (void)wb_logDegrade:(NSString *)reason {
    if (self.loggedDegrade) return;
    self.loggedDegrade = YES;
    NSLog(@"[AlertCenter] %@", reason);
}

#pragma mark UNUserNotificationCenterDelegate

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    // 便签是 LSUIElement，前台也要把横幅显示出来
    UNNotificationPresentationOptions options = UNNotificationPresentationOptionBanner |
                                                UNNotificationPresentationOptionList |
                                                UNNotificationPresentationOptionSound;
    completionHandler(options);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    NSDictionary *info = response.notification.request.content.userInfo;

    NSString *actionType = [self wb_string:info[@"actionType"]] ?: @"none";
    NSString *target = [self wb_string:info[@"target"]] ?: @"";
    NSString *alertId = [self wb_string:info[@"id"]] ?: @"";
    WBAlertOpenHandler handler = self.openHandler;

    dispatch_async(dispatch_get_main_queue(), ^{
        if (handler) handler(actionType, target, alertId);
        completionHandler();
    });
}

#pragma mark 自测钩子

- (void)wb_debugSetNotificationSink:(void (^)(NSDictionary *))sink {
    self.notificationSink = sink;
}

@end
