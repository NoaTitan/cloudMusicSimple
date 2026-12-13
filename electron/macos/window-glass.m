#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/runtime.h>
#import "window-glass.h"
#include <math.h>
#include <string.h>

#if __has_include(<AppKit/NSGlassEffectView.h>)
#import <AppKit/NSGlassEffectView.h>
// Feed the sharp wallpaper to AppKit. A pre-blurred image loses the detail that
// the glass bends around its edges. The user's wallpaper veil still sits below the glass.
API_AVAILABLE(macos(26.0))
@interface CloudMusicGlassBackdrop : NSView
@property (strong) NSImageView *wallpaper;
@property (strong) NSView *veil;
@property (nonatomic) CGFloat zoom;
@property CGFloat veilAlpha;
@end

API_AVAILABLE(macos(26.0))
@interface CloudMusicGlassStage : NSView
@property (strong) CloudMusicGlassBackdrop *backdrop;
@property (strong) NSMutableDictionary<NSString *, NSGlassEffectView *> *panels;
@end

// Draw the two brand-color ellipses in window coordinates, matching the CSS default wallpaper.
static void drawTint(CGContextRef context, CGPoint center, CGSize radius, NSColor *color) {
  if (radius.width <= 0 || radius.height <= 0) return;
  CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  NSArray *colors = @[(__bridge id)color.CGColor, (__bridge id)[color colorWithAlphaComponent:0].CGColor];
  CGGradientRef gradient = CGGradientCreateWithColors(space, (__bridge CFArrayRef)colors, NULL);
  CGContextSaveGState(context);
  CGContextTranslateCTM(context, center.x, center.y);
  CGContextScaleCTM(context, radius.width, radius.height);
  CGContextDrawRadialGradient(context, gradient, CGPointZero, 0, CGPointZero, 1, 0);
  CGContextRestoreGState(context);
  CGGradientRelease(gradient);
  CGColorSpaceRelease(space);
}

@implementation CloudMusicGlassBackdrop
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.wantsLayer = YES;
    self.clipsToBounds = YES;
    self.accessibilityHidden = YES;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    self.layerContentsRedrawPolicy = NSViewLayerContentsRedrawOnSetNeedsDisplay;
    _zoom = 1;
    _wallpaper = [[NSImageView alloc] initWithFrame:NSZeroRect];
    _wallpaper.imageScaling = NSImageScaleAxesIndependently;
    _wallpaper.animates = YES;
    [self addSubview:_wallpaper];
    _veil = [[NSView alloc] initWithFrame:self.bounds];
    _veil.wantsLayer = YES;
    _veil.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [self addSubview:_veil];
  }
  return self;
}
- (BOOL)isFlipped { return YES; }

- (void)setZoom:(CGFloat)zoom {
  if (_zoom == zoom) return;
  _zoom = zoom;
  self.needsDisplay = YES;
}

- (void)layout {
  [super layout];
  NSSize image = self.wallpaper.image.size;
  NSSize box = self.bounds.size;
  if (image.width > 0 && image.height > 0) {
    // Match CSS background-size: cover, including the centered crop on resize.
    CGFloat scale = MAX(box.width / image.width, box.height / image.height);
    NSSize size = NSMakeSize(scale * image.width, scale * image.height);
    self.wallpaper.frame = NSMakeRect((box.width - size.width) / 2, (box.height - size.height) / 2, size.width, size.height);
  }
}
- (void)setFrameSize:(NSSize)size {
  [super setFrameSize:size];
  self.needsDisplay = YES;
  self.needsLayout = YES;
}

- (void)drawRect:(NSRect)dirtyRect {
  [[NSColor colorWithSRGBRed:244./255 green:244./255 blue:246./255 alpha:1] setFill];
  NSRectFill(dirtyRect);
  CGSize size = self.bounds.size;
  CGContextRef context = NSGraphicsContext.currentContext.CGContext;
  drawTint(context, CGPointZero, CGSizeMake(MIN(210 * self.zoom, size.width * .33), MIN(155 * self.zoom, size.height * .28)),
           [NSColor colorWithSRGBRed:194./255 green:12./255 blue:12./255 alpha:.30]);
  drawTint(context, CGPointMake(size.width, size.height), CGSizeMake(MIN(220 * self.zoom, size.width * .33), MIN(165 * self.zoom, size.height * .28)),
           [NSColor colorWithSRGBRed:150./255 green:8./255 blue:8./255 alpha:.28]);
}
@end

// All interaction and accessibility remain in the web controls and the standard traffic lights.
// A surface above the library must not intercept pointer input meant for Chromium.
API_AVAILABLE(macos(26.0))
@interface CloudMusicTransportGlass : NSGlassEffectView
@end
@implementation CloudMusicTransportGlass
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

@implementation CloudMusicGlassStage
- (instancetype)initWithFrame:(NSRect)frame {
  if ((self = [super initWithFrame:frame])) {
    self.wantsLayer = YES;
    self.clipsToBounds = YES;
    self.accessibilityHidden = YES;
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    _panels = [NSMutableDictionary dictionary];
    _backdrop = [[CloudMusicGlassBackdrop alloc] initWithFrame:self.bounds];
    [self addSubview:_backdrop];
  }
  return self;
}
- (BOOL)isFlipped { return YES; }
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

static NSView *contentView(napi_env env, napi_value handle) {
  void *bytes;
  size_t length;
  if (napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok || length != sizeof(void *)) return nil;
  void *pointer;
  memcpy(&pointer, bytes, sizeof(pointer));
  return ((__bridge NSView *)pointer).window.contentView;
}

API_AVAILABLE(macos(26.0))
static CloudMusicGlassStage *glassStage(NSView *content, BOOL create) {
  for (NSView *child in content.subviews) {
    if ([child isKindOfClass:CloudMusicGlassStage.class]) return (CloudMusicGlassStage *)child;
  }
  if (!create || !content) return nil;
  CloudMusicGlassStage *stage = [[CloudMusicGlassStage alloc] initWithFrame:content.bounds];
  [content addSubview:stage positioned:NSWindowBelow relativeTo:nil];
  return stage;
}

static double number(napi_env env, napi_value obj, const char *key, double fallback) {
  napi_value value;
  double n;
  if (napi_get_named_property(env, obj, key, &value) == napi_ok &&
      napi_get_value_double(env, value, &n) == napi_ok && isfinite(n)) return n;
  return fallback;
}
static bool flag(napi_env env, napi_value obj, const char *key) {
  napi_value value;
  bool enabled = false;
  if (napi_get_named_property(env, obj, key, &value) == napi_ok) napi_get_value_bool(env, value, &enabled);
  return enabled;
}
static NSString *panelID(napi_env env, napi_value item) {
  napi_value value;
  char identifier[16];
  size_t count;
  if (napi_get_named_property(env, item, "id", &value) != napi_ok ||
      napi_get_value_string_utf8(env, value, identifier, sizeof(identifier), &count) != napi_ok) return nil;
  NSString *name = [NSString stringWithUTF8String:identifier];
  return [@[@"sidebar", @"search", @"account", @"player", @"songs", @"symbol", @"subscribe", @"playAll", @"refresh"] containsObject:name] ? name : nil;
}

// Copy image bytes only on a wallpaper change. Geometry-only updates must not restart a GIF.
API_AVAILABLE(macos(26.0))
static BOOL updateBackdrop(CloudMusicGlassBackdrop *backdrop, napi_env env, napi_value config) {
  napi_value value;
  napi_valuetype type;
  if (napi_get_named_property(env, config, "image", &value) != napi_ok || napi_typeof(env, value, &type) != napi_ok) return NO;
  if (type == napi_null) {
    backdrop.wallpaper.image = nil;
  } else if (type != napi_undefined) {
    void *bytes;
    size_t length;
    if (napi_get_buffer_info(env, value, &bytes, &length) != napi_ok || !length) return NO;
    NSImage *image = [[NSImage alloc] initWithData:[NSData dataWithBytes:bytes length:length]];
    if (!image.isValid || image.size.width <= 0 || image.size.height <= 0) return NO;
    backdrop.wallpaper.image = image;
  }
  CGFloat zoom = number(env, config, "zoom", 1);
  if (zoom > 0) backdrop.zoom = zoom;
  CGFloat veilAlpha = backdrop.wallpaper.image ? MIN(1, MAX(0, number(env, config, "veil", 0))) : 0;
  if (veilAlpha != backdrop.veilAlpha) {
    backdrop.veilAlpha = veilAlpha;
    backdrop.veil.layer.backgroundColor = [NSColor colorWithSRGBRed:1 green:1 blue:1 alpha:veilAlpha].CGColor;
  }
  if (type != napi_undefined) backdrop.needsLayout = YES;
  return YES;
}

API_AVAILABLE(macos(26.0))
static BOOL syncGlass(napi_env env, napi_value args[]) {
  NSView *content = contentView(env, args[0]);
  uint32_t length;
  if (!content || napi_get_array_length(env, args[1], &length) != napi_ok || length > 9) return NO;
  BOOL enabled = length > 0 && !flag(env, args[2], "immersive");
  CloudMusicGlassStage *stage = glassStage(content, enabled);
  if (!enabled) {
    // AppKit and Chromium present independently. Keep the last opaque wallpaper
    // under the web view so a frame of late/early cutouts cannot expose black.
    // Suspend expensive materials and animated wallpapers behind the detail page.
    for (NSGlassEffectView *panel in stage.panels.allValues) panel.hidden = YES;
    stage.backdrop.wallpaper.animates = NO;
    return YES;
  }
  if (stage && !updateBackdrop(stage.backdrop, env, args[2])) {
    stage.hidden = YES;
    return NO;
  }
  if (!stage.backdrop.wallpaper.animates) stage.backdrop.wallpaper.animates = YES;
  NSMutableSet<NSString *> *visible = [NSMutableSet set];
  for (uint32_t i = 0; i < length; i++) {
    napi_value item;
    if (napi_get_element(env, args[1], i, &item) != napi_ok) return NO;
    NSString *name = panelID(env, item);
    if (!name || [visible containsObject:name]) { stage.hidden = YES; return NO; }
    if ([name isEqual:@"player"]) continue; // Attached controls own this above-page surface.
    NSGlassEffectView *panel = stage.panels[name];
    if (!panel) {
      panel = [[NSGlassEffectView alloc] initWithFrame:NSZeroRect];
      // Preserve the refracting rim on every surface. The renderer adapts contrast on text only.
      panel.style = NSGlassEffectViewStyleClear;
      panel.accessibilityHidden = YES;
      stage.panels[name] = panel;
      // A newly mounted song list must sit below the floating transport regardless of creation order.
      if ([name isEqual:@"songs"]) [stage addSubview:panel positioned:NSWindowAbove relativeTo:stage.backdrop];
      else [stage addSubview:panel];
    }
    NSRect frame = NSMakeRect(number(env, item, "x", 0), number(env, item, "y", 0),
                              MAX(0, number(env, item, "width", 0)), MAX(0, number(env, item, "height", 0)));
    CGFloat radius = MAX(0, number(env, item, "radius", 0));
    NSAppearanceName appearance = flag(env, item, "dark") ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
    if (!NSEqualRects(panel.frame, frame)) panel.frame = frame;
    if (panel.cornerRadius != radius) panel.cornerRadius = radius;
    if (![panel.appearance.name isEqual:appearance]) panel.appearance = [NSAppearance appearanceNamed:appearance];
    if (panel.hidden) panel.hidden = NO;
    [visible addObject:name];
  }
  for (NSString *name in stage.panels) {
    if (!stage.panels[name].hidden && ![visible containsObject:name]) stage.panels[name].hidden = YES;
  }
  if (stage.hidden) stage.hidden = NO;
  return YES;
}

// Chromium and AppKit can present a frame apart. Scale the menu document in the
// same Core Animation transaction as its lens, without reflowing any queue rows.
static void scaleMenuControls(NSView *controls, napi_env env, napi_value bounds) {
  if (!controls.wantsLayer) controls.wantsLayer = YES;
  CALayer *layer = controls.layer;
  CGFloat scale = number(env, bounds, "scale", 1);
  CGFloat pivot = number(env, bounds, "pivot", .5);
  CATransform3D transform = CATransform3DMakeScale(scale, scale, 1);
  // A sublayer transform is relative to the hosting layer's anchor point.
  transform.m41 = (pivot - layer.anchorPoint.x) * NSWidth(controls.bounds) * (1 - scale);
  transform.m42 = ((controls.isFlipped ? 1 : 0) - layer.anchorPoint.y) * NSHeight(controls.bounds) * (1 - scale);
  layer.sublayerTransform = transform;
}

// The stage is behind Chromium. Floating surfaces instead sample the live composited
// page (including scrolling rows and lyrics), with only their controls in a child panel.
static const char overlaysKey = 0;
API_AVAILABLE(macos(26.0))
static BOOL positionOverlay(NSView *content, napi_env env, napi_value bounds, napi_value kind) {
  if (!content) return NO;
  char key[16];
  if (napi_get_value_string_utf8(env, kind, key, sizeof(key), NULL) != napi_ok) return NO;
  NSString *name = [NSString stringWithUTF8String:key];
  NSArray<NSString *> *order = @[@"player", @"notice", @"account", @"menu", @"drawer"];
  NSUInteger index = [order indexOfObject:name];
  if (index == NSNotFound) return NO;
  NSMutableDictionary<NSString *, NSGlassEffectView *> *overlays = objc_getAssociatedObject(content, &overlaysKey);
  NSGlassEffectView *glass = overlays[name];
  napi_valuetype type;
  napi_typeof(env, bounds, &type);
  if (type == napi_null) {
    // Keep one detached view for each role. Hidden panels do not sample the page.
    [glass removeFromSuperview];
    return YES;
  }
  if (!overlays) {
    overlays = [NSMutableDictionary dictionary];
    objc_setAssociatedObject(content, &overlaysKey, overlays, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  }
  if (!glass) {
    glass = [[CloudMusicTransportGlass alloc] initWithFrame:NSZeroRect];
    // A drawer spans both headings and artwork. Regular glass separates those
    // competing labels while retaining the system's lens and specular edge.
    glass.style = [name isEqual:@"drawer"] ? NSGlassEffectViewStyleRegular : NSGlassEffectViewStyleClear;
    glass.wantsLayer = YES;
    glass.accessibilityHidden = YES;
    overlays[name] = glass;
  }
  if (!glass.superview) {
    // Preserve stacking even if the transport reattaches after a menu has opened.
    NSView *above = nil;
    for (NSUInteger i = index+1; i < order.count; i++) {
      if (overlays[order[i]].superview) { above = overlays[order[i]]; break; }
    }
    [content addSubview:glass positioned:above ? NSWindowBelow : NSWindowAbove relativeTo:above];
  }
  // Popovers can straddle a dark banner and a light list. Tint the system glass
  // opposite the label color instead of fading the whole view and its specular rim.
  if ([name isEqual:@"menu"] || [name isEqual:@"notice"] || [name isEqual:@"account"]) {
    BOOL lightInk = flag(env, bounds, "lightInk");
    NSColor *tint = [NSColor colorWithWhite:lightInk ? 0 : 1 alpha:lightInk ? .12 : .18];
    if (![glass.tintColor isEqual:tint]) glass.tintColor = tint;
  }
  BOOL detail = [name isEqual:@"player"] && flag(env, bounds, "detail");
  NSAppearanceName appearance = (detail || [name isEqual:@"drawer"]) ? NSAppearanceNameAqua : NSAppearanceNameDarkAqua;
  if (![glass.appearance.name isEqual:appearance]) glass.appearance = [NSAppearance appearanceNamed:appearance];
  CGFloat width = number(env, bounds, "width", 0), height = number(env, bounds, "height", 0);
  CGFloat y = number(env, bounds, "y", 0);
  NSRect frame = NSMakeRect(number(env, bounds, "x", 0), content.isFlipped ? y : NSHeight(content.bounds)-y-height, width, height);
  CGFloat radius = number(env, bounds, "radius", 22);
  BOOL changed = !NSEqualSizes(glass.frame.size, frame.size) || glass.cornerRadius != radius;
  if (!NSEqualRects(glass.frame, frame)) glass.frame = frame;
  if (glass.cornerRadius != radius) glass.cornerRadius = radius;
  if (changed) {
    // A white list and the clear menu can otherwise merge on the stock canvas.
    // Use the known outline so Core Animation needn't rasterize live text for its shadow.
    CGPathRef path = CGPathCreateWithRoundedRect(glass.bounds, radius, radius, NULL);
    glass.layer.shadowPath = path;
    glass.layer.shadowOffset = CGSizeMake(0, -2);
    glass.layer.shadowRadius = 9;
    glass.layer.shadowOpacity = 0.15;
    CGPathRelease(path);
  }
  return YES;
}

static void addNumber(napi_env env, napi_value record, const char *key, double number) {
  napi_value value;
  napi_create_double(env, number, &value);
  napi_set_named_property(env, record, key, value);
}
static void addString(napi_env env, napi_value record, const char *key, NSString *str) {
  napi_value value;
  napi_create_string_utf8(env, str.UTF8String, NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, record, key, value);
}

// Read-only main-process diagnostics inspect live AppKit objects rather than echoing IPC input.
API_AVAILABLE(macos(26.0))
static void inspectPanels(napi_env env, napi_value result, napi_value handle) {
  CloudMusicGlassStage *stage = glassStage(contentView(env, handle), NO);
  // The detail transport remains visible when the library materials are suspended.
  uint32_t index = 0;
  NSMutableDictionary *surfaces = stage && !stage.hidden ? [stage.panels mutableCopy] : [NSMutableDictionary dictionary];
  NSView *content = contentView(env, handle);
  NSDictionary<NSString *, NSGlassEffectView *> *overlays = objc_getAssociatedObject(content, &overlaysKey);
  for (NSString *kind in overlays) {
    if (overlays[kind].superview) surfaces[[kind isEqual:@"account"] ? @"accountPanel" : kind] = overlays[kind];
  }
  for (NSString *name in [surfaces.allKeys sortedArrayUsingSelector:@selector(compare:)]) {
    NSGlassEffectView *view = surfaces[name];
    if (view.hidden) continue;
    napi_value record, dark, tinted;
    napi_create_object(env, &record);
    addString(env, record, "id", name);
    addString(env, record, "className", view.className);
    addString(env, record, "style", view.style == NSGlassEffectViewStyleRegular ? @"regular" : @"clear");
    addNumber(env, record, "materialOpacity", view.alphaValue);
    addNumber(env, record, "wallpaperFilterCount", stage.backdrop.contentFilters.count);
    napi_get_boolean(env, view.tintColor != nil, &tinted);
    napi_set_named_property(env, record, "tinted", tinted);
    napi_value nativeGlass, overlay;
    napi_get_boolean(env, [view isKindOfClass:NSGlassEffectView.class], &nativeGlass);
    napi_set_named_property(env, record, "nativeGlass", nativeGlass);
    napi_get_boolean(env, view.superview == content && (!stage || [content.subviews indexOfObject:view] > [content.subviews indexOfObject:stage]), &overlay);
    napi_set_named_property(env, record, "aboveStage", overlay);
    NSRect frame = [view convertRect:view.bounds toView:stage ?: content];
    if (!stage && !content.isFlipped) frame.origin.y = NSHeight(content.bounds) - NSMaxY(frame);
    addNumber(env, record, "x", frame.origin.x);
    addNumber(env, record, "y", frame.origin.y);
    addNumber(env, record, "width", frame.size.width);
    addNumber(env, record, "height", frame.size.height);
    addNumber(env, record, "radius", view.cornerRadius);
    napi_get_boolean(env, [view.appearance.name isEqual:NSAppearanceNameDarkAqua], &dark);
    napi_set_named_property(env, record, "dark", dark);
    napi_set_element(env, result, index++, record);
  }
}
#endif

static napi_value setGlass(napi_env env, napi_callback_info info) {
  size_t count = 3;
  napi_value args[3], result;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  BOOL active = NO;
#if __has_include(<AppKit/NSGlassEffectView.h>)
  if (@available(macOS 26.0, *)) {
    if (count == 3) active = syncGlass(env, args);
  }
#endif
  napi_get_boolean(env, active, &result);
  return result;
}
static napi_value inspectGlass(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value handle, result;
  napi_get_cb_info(env, info, &count, &handle, NULL, NULL);
  napi_create_array(env, &result);
#if __has_include(<AppKit/NSGlassEffectView.h>)
  if (@available(macOS 26.0, *)) {
    if (count == 1) inspectPanels(env, result, handle);
  }
#endif
  return result;
}

static napi_value setOverlayGlass(napi_env env, napi_callback_info info) {
  size_t count = 4;
  napi_value args[4], result;
  napi_get_cb_info(env, info, &count, args, NULL, NULL);
  BOOL active = NO;
#if __has_include(<AppKit/NSGlassEffectView.h>)
  if (@available(macOS 26.0, *)) {
    if (count >= 3) {
      // Non-menu overlays have no child transform and pass undefined here.
      bool hasControls = false;
      if (count == 4) napi_is_buffer(env, args[3], &hasControls);
      NSView *controls = hasControls ? contentView(env, args[3]) : nil;
      if (controls) {
        [CATransaction begin];
        [CATransaction setDisableActions:YES];
      }
      active = positionOverlay(contentView(env, args[0]), env, args[1], args[2]);
      if (controls) {
        if (active) scaleMenuControls(controls, env, args[1]);
        [CATransaction commit];
      }
    }
  }
#endif
  napi_get_boolean(env, active, &result);
  return result;
}

void registerWindowGlass(napi_env env, napi_value module) {
  napi_property_descriptor methods[] = {
    { .utf8name = "setGlass", .method = setGlass },
    { .utf8name = "setOverlayGlass", .method = setOverlayGlass },
    { .utf8name = "inspectGlass", .method = inspectGlass },
  };
  napi_define_properties(env, module, sizeof(methods) / sizeof(methods[0]), methods);
}
