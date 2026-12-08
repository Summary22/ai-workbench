//
//  StatusBar.h
//  AI 工作台 · 菜单栏
//

//  职责：只负责一个 NSStatusItem + 挂主程序传入的菜单；菜单内容由 main.m 构建。
//
//  用法（main.m）：
//      StatusBar *statusBar = [[StatusBar alloc] initWithMenuBuilder:^NSMenu *{
//          NSMenu *menu = [[NSMenu alloc] init];
//          // 「显示便签 / 展开工作台 / 刷新 / 开机自启 / 退出」…
//          return menu;
//      }];
//      [statusBar setTitle:@"¥12.4"];
//
//  注意：必须在主线程初始化；builder 在每次菜单弹出前调用，用来刷新勾选态。
//

#import <Foundation/Foundation.h>

@class NSMenu;

NS_ASSUME_NONNULL_BEGIN

@interface StatusBar : NSObject

/// builder 在每次菜单即将弹出时调用，返回完整菜单（可带勾选态）。
- (instancetype)initWithMenuBuilder:(nullable NSMenu *(^)(void))builder;

/// 图标旁的可选短文字；传 nil / @"" 只显示图标。
- (void)setTitle:(nullable NSString *)title;

@end

NS_ASSUME_NONNULL_END
