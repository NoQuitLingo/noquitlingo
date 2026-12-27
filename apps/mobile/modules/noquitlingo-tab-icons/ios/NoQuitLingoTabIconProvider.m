#import "NoQuitLingoTabIconProvider.h"
#import <UIKit/UIKit.h>
#import <QuartzCore/QuartzCore.h>
#import <RNScreens/RNSTabIconImageProvider.h>
#import <RNScreens/RNSTabBarController.h>
#import <RNScreens/RNSTabsScreenComponentView.h>
#import <RNScreens/RNSTabsScreenViewController.h>
#import <RNSVG/RNSVGPathParser.h>

@interface NoQuitLingoTabIconProvider : NSObject <RNSTabIconImageProvider, RNSTabsNavigationStateObserver>
- (instancetype)initWithIcon:(NSDictionary *)icon name:(NSString *)name sampleRate:(double)sampleRate;
@end

@implementation NoQuitLingoTabIconProvider {
  NSDictionary *_icon;
  NSString *_name;
  double _sampleRate;
  __weak RNSTabsScreenComponentView *_screen;
  __weak RNSTabBarController *_container;
  __weak UITabBarItem *_item;
  NSString *_lastSelectedKey;
  UIImage *_inactiveImage;
  UIImage *_restImage;
  UIImage *_currentImage;
  CGFloat _imageScale;
  CADisplayLink *_displayLink;
  CFTimeInterval _startedAt;
  NSInteger _frameIndex;
  NSUInteger _drawnFrames;
  BOOL _invalidated;
}

- (instancetype)initWithIcon:(NSDictionary *)icon name:(NSString *)name sampleRate:(double)sampleRate
{
  if ((self = [super init])) {
    _icon = icon;
    _name = name;
    _sampleRate = sampleRate;
    _frameIndex = -1;
    NSNotificationCenter *notifications = NSNotificationCenter.defaultCenter;
    [notifications addObserver:self selector:@selector(cancelForNotification:) name:UIApplicationWillResignActiveNotification object:nil];
    [notifications addObserver:self selector:@selector(cancelForNotification:) name:UISceneWillDeactivateNotification object:nil];
    [notifications addObserver:self selector:@selector(cancelForNotification:) name:UIAccessibilityReduceMotionStatusDidChangeNotification object:nil];
  }
  return self;
}

- (void)configureImagesForTabBarItem:(UITabBarItem *)item screen:(RNSTabsScreenComponentView *)screen
{
  if (_invalidated) return;
  _screen = screen;
  RNSTabBarController *container = [screen.controller.tabBarController isKindOfClass:RNSTabBarController.class]
      ? (RNSTabBarController *)screen.controller.tabBarController : nil;
  if (_container != container) {
    [self stopWithReason:@"container-change"];
    [self disconnectObserver];
    _container = container;
    _lastSelectedKey = container.navigationState.selectedScreenKey;
    [container addNavigationStateObserver:self];
  }
  CGFloat scale = MAX(1, screen.traitCollection.displayScale);
  if (_inactiveImage == nil || _imageScale != scale) {
    _imageScale = scale;
    NSArray *parts = [_icon[@"frames"] lastObject][@"parts"];
    _inactiveImage = [self renderParts:parts active:NO];
    _restImage = [self renderParts:parts active:YES];
    _currentImage = _restImage;
    _frameIndex = -1;
  }
  // An appearance/badge refresh may replace the item. Preserve the current frame
  // and keep a single writer rather than letting async fallback loaders race it.
  _item = item;
  if (item.image != _inactiveImage) item.image = _inactiveImage;
  if (item.selectedImage != _currentImage) item.selectedImage = _currentImage;
}

- (UIImage *)renderParts:(NSArray<NSDictionary *> *)parts active:(BOOL)active
{
  UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
  format.scale = _imageScale;
  format.opaque = NO;
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(26, 26) format:format];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *rendererContext) {
    CGContextRef context = rendererContext.CGContext;
    CGContextScaleCTM(context, 26.0 / 24.0, 26.0 / 24.0);
    NSArray<NSDictionary *> *definitions = self->_icon[@"parts"];
    [parts enumerateObjectsUsingBlock:^(NSDictionary *part, NSUInteger index, BOOL *stop) {
      NSDictionary *definition = definitions[index];
      BOOL filled = [definition[@"filled"] boolValue];
      CGFloat opacity = [part[@"opacity"] doubleValue];
      if (opacity <= 0 || (filled && !active)) return;
      RNSVGPathParser *parser = [[RNSVGPathParser alloc] initWithPathString:part[@"d"]];
      CGContextSaveGState(context);
      CGContextSetAlpha(context, opacity);
      CGContextSetRGBStrokeColor(context, 0, 0, 0, 1);
      CGContextSetRGBFillColor(context, 0, 0, 0, 1);
      CGContextSetLineCap(context, kCGLineCapRound);
      CGContextSetLineJoin(context, kCGLineJoinRound);
      CGContextSetLineWidth(context, [part[@"strokeWidth"] doubleValue]);
      CGFloat dash = [definition[@"dashLength"] doubleValue];
      if (dash > 0) {
        CGFloat lengths[] = {dash, dash};
        CGContextSetLineDash(context, [part[@"strokeDashoffset"] doubleValue], lengths, 2);
      }
      CGContextAddPath(context, [parser getPath]);
      CGContextDrawPath(context, filled ? kCGPathFill : kCGPathStroke);
      CGContextRestoreGState(context);
    }];
  }];
  return [image imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate];
}

- (BOOL)hasAttachedItem
{
  return _item != nil && _container != nil && _screen.controller.parentViewController == _container &&
      _screen.controller.tabBarItem == _item && _container.viewIfLoaded.window != nil;
}

- (BOOL)canAnimate
{
  return !_invalidated && !UIAccessibilityIsReduceMotionEnabled() && [self hasAttachedItem] &&
      UIApplication.sharedApplication.applicationState == UIApplicationStateActive &&
      _container.view.window.windowScene.activationState == UISceneActivationStateForegroundActive &&
      _container.selectedViewController == _screen.controller;
}

- (void)startMotion
{
  [self stopWithReason:@"retarget"];
  if (![self canAnimate]) return;
  _startedAt = CACurrentMediaTime();
  _drawnFrames = 0;
  _displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
  [_displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
  [self showFrame:0];
#if DEBUG
  if ([NSUserDefaults.standardUserDefaults boolForKey:@"NoQuitLingoTabIconTrace"])
    NSLog(@"NoQuitLingoTabIcon start %@ duration=%@", _name, _icon[@"duration"]);
#endif
}

- (void)showFrame:(NSInteger)index
{
  if (index == _frameIndex) return;
  NSArray *frames = _icon[@"frames"];
  index = MIN(MAX(0, index), (NSInteger)frames.count - 1);
  _currentImage = [self renderParts:frames[index][@"parts"] active:YES];
  _frameIndex = index;
  _drawnFrames++;
  if ([self hasAttachedItem] && _item.selectedImage != _currentImage) {
    // Updating an item also touches UIKit's presentation. Do not disable its
    // in-flight selection/press animations while publishing an icon frame.
    _item.selectedImage = _currentImage;
  }
}

- (void)tick:(CADisplayLink *)link
{
  if (![self canAnimate]) { [self stopWithReason:@"inactive"]; return; }
  double elapsed = MAX(0, (link.timestamp - _startedAt) * 1000);
  if (elapsed >= [_icon[@"duration"] doubleValue]) { [self stopWithReason:@"complete"]; return; }
  [self showFrame:(NSInteger)llround(elapsed * _sampleRate / 1000)];
}

- (void)stopWithReason:(NSString *)reason
{
  BOOL wasRunning = _displayLink != nil;
  [_displayLink invalidate];
  _displayLink = nil;
  _frameIndex = -1;
  _currentImage = _restImage;
  if (_restImage != nil && [self hasAttachedItem] && _item.selectedImage != _restImage) {
    _item.selectedImage = _restImage;
  }
#if DEBUG
  if (wasRunning && [NSUserDefaults.standardUserDefaults boolForKey:@"NoQuitLingoTabIconTrace"])
    NSLog(@"NoQuitLingoTabIcon stop %@ reason=%@ frames=%lu", _name, reason, (unsigned long)_drawnFrames);
#endif
}

- (void)cancelForNotification:(NSNotification *)notification
{
  if ([notification.name isEqualToString:UISceneWillDeactivateNotification] &&
      notification.object != _container.viewIfLoaded.window.windowScene) return;
  [self stopWithReason:notification.name];
}

- (void)tabsContainer:(RNSTabBarController *)container
     didUpdateStateTo:(RNSTabsNavigationState *)state
          withContext:(RNSTabsNavigationStateUpdateContext *)context
{
  if (_invalidated || container != _container) return;
  NSString *previous = _lastSelectedKey;
  _lastSelectedKey = state.selectedScreenKey;
  if (context.isRepeated || [previous isEqualToString:state.selectedScreenKey]) return;
  if ([state.selectedScreenKey isEqualToString:_screen.screenKey]) {
    // Initial focus and resuming a navigator never replay an old selection.
    if (previous != nil) [self startMotion];
  } else {
    [self stopWithReason:@"deselected"];
  }
}

- (void)tabsContainer:(RNSTabBarController *)container
    rejectedStateUpdate:(RNSTabsNavigationStateUpdateRequest *)request
           currentState:(RNSTabsNavigationState *)state
             withReason:(RNSTabsNavigationStateRejectionReason)reason {}

- (void)tabsContainer:(RNSTabBarController *)container
    preventedSelectionOf:(NSString *)key currentState:(RNSTabsNavigationState *)state {}

- (void)disconnectObserver
{
  RNSTabBarController *container = _container;
  _container = nil;
  // Registry changes are forbidden during navigation event emission.
  if (container != nil) dispatch_async(dispatch_get_main_queue(), ^{ [container removeNavigationStateObserver:self]; });
}

- (void)invalidate
{
  if (_invalidated) return;
  [self stopWithReason:@"invalidated"];
  _invalidated = YES;
  [self disconnectObserver];
  [NSNotificationCenter.defaultCenter removeObserver:self];
  _screen = nil;
  _item = nil;
}

- (void)dealloc
{
  [_displayLink invalidate];
  [NSNotificationCenter.defaultCenter removeObserver:self];
}
@end

@implementation NoQuitLingoTabIconProviderInstaller
+ (void)install
{
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSBundle *owner = [NSBundle bundleForClass:self];
    NSURL *bundleURL = [owner URLForResource:@"NoQuitLingoTabIcons" withExtension:@"bundle"];
    NSBundle *bundle = bundleURL != nil ? [NSBundle bundleWithURL:bundleURL] : nil;
    NSURL *dataURL = [bundle URLForResource:@"navigation-icon-motion" withExtension:@"json"];
    NSData *data = dataURL != nil ? [NSData dataWithContentsOfURL:dataURL] : nil;
    NSDictionary *motion = data != nil ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
    if ([motion[@"version"] integerValue] != 1 || [motion[@"sampleRate"] doubleValue] <= 0) {
      NSLog(@"NoQuitLingoTabIcon: native icon resource unavailable; keeping static fallback icons");
      return;
    }
    RNSSetTabIconImageProviderFactory(^id<RNSTabIconImageProvider>(NSString *resource) {
      NSString *prefix = @"noquitlingo/";
      if (![resource hasPrefix:prefix]) return nil;
      NSString *name = [resource substringFromIndex:prefix.length];
      NSDictionary *icon = motion[@"icons"][name];
      if (icon == nil) return nil;
      return [[NoQuitLingoTabIconProvider alloc] initWithIcon:icon name:name sampleRate:[motion[@"sampleRate"] doubleValue]];
    });
  });
}
@end
