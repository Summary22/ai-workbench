//
//  StatusBar.m
//  AI 工作台 · 菜单栏
//

//

#import "StatusBar.h"

#import <Cocoa/Cocoa.h>

@interface StatusBar () <NSMenuDelegate>
@property (nonatomic, strong) NSStatusItem *statusItem;
@property (nonatomic, copy, nullable) NSMenu *(^menuBuilder)(void);
@end

@implementation StatusBar

- (instancetype)initWithMenuBuilder:(NSMenu *(^)(void))builder {
    self = [super init];
    if (!self) return nil;

    NSAssert([NSThread isMainThread], @"StatusBar 必须在主线程初始化");

    _menuBuilder = [builder copy];

    _statusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSSquareStatusItemLength];
    _statusItem.visible = YES;

    NSStatusBarButton *button = _statusItem.button;
    button.toolTip = @"AI 工作台";
    if (@available(macOS 11.0, *)) {
        NSImage *icon = [NSImage imageWithSystemSymbolName:@"sparkles"
                                 accessibilityDescription:@"AI 工作台"];
        if (icon) {
            icon.template = YES;
            button.image = icon;
            button.imagePosition = NSImageOnly;
            button.imageScaling = NSImageScaleProportionallyDown;
        }
    }
    if (!button.image) button.title = @"◎";   // 拿不到 SF Symbol 时的兜底

    NSMenu *menu = [[NSMenu alloc] initWithTitle:@"AI 工作台"];
    menu.delegate = self;
    _statusItem.menu = menu;
    return self;
}

- (void)dealloc {
    if (_statusItem) {
        [[NSStatusBar systemStatusBar] removeStatusItem:_statusItem];
        _statusItem = nil;
    }
}

- (void)setTitle:(NSString *)title {
    NSString *text = [title copy];
    dispatch_block_t apply = ^{
        NSStatusBarButton *button = self.statusItem.button;
        if (!button) return;
        BOOL hasText = (text.length > 0);
        button.title = hasText ? text : @"";
        button.imagePosition = hasText ? NSImageLeading : NSImageOnly;
        self.statusItem.length = hasText ? NSVariableStatusItemLength : NSSquareStatusItemLength;
    };
    if ([NSThread isMainThread]) {
        apply();
    } else {
        dispatch_async(dispatch_get_main_queue(), apply);
    }
}

#pragma mark - NSMenuDelegate

// 每次菜单弹出前重建，保证「开机自启」等勾选态是最新的。
- (void)menuNeedsUpdate:(NSMenu *)menu {
    NSMenu *fresh = self.menuBuilder ? self.menuBuilder() : nil;
    NSArray<NSMenuItem *> *items = fresh ? [fresh.itemArray copy] : @[];

    [menu removeAllItems];
    for (NSMenuItem *item in items) {
        [menu addItem:item];
    }
}

@end
