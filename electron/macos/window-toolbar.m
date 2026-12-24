#import <AppKit/AppKit.h>
#import "window-glass.h"
#include <string.h>

@interface CloudMusicWindowToolbar : NSToolbar
@end

@implementation CloudMusicWindowToolbar

// An empty visible toolbar would reserve a strip in the fullscreen Space. Preserve AppKit's
// chosen frame on each transition, including when it restores onto a different display.
- (void)updateForFullScreen:(NSNotification *)notification {
  NSWindow *window = notification.object;
  NSRect frame = window.frame;
  self.visible = [notification.name isEqualToString:NSWindowDidExitFullScreenNotification];
  [window setFrame:frame display:NO];
}

@end

// The main process passes only BrowserWindow.getNativeWindowHandle(), a buffer containing an NSView *.
static napi_value attachToolbar(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value handle;
  void *bytes;
  size_t length;
  if (napi_get_cb_info(env, info, &count, &handle, NULL, NULL) != napi_ok || count != 1 ||
      napi_get_buffer_info(env, handle, &bytes, &length) != napi_ok || length != sizeof(void *)) {
    napi_throw_type_error(env, NULL, "Expected a native window handle");
    return NULL;
  }

  void *pointer;
  memcpy(&pointer, bytes, sizeof(pointer));
  NSView *view = (__bridge NSView *)pointer;
  NSWindow *window = view.window;
  if (!window) {
    napi_throw_error(env, NULL, "The content view has no window");
    return NULL;
  }

  // AppKit chooses the larger continuous window corners for a unified toolbar.
  // The toolbar has no items; Electron's full-size content view still receives input.
  NSRect frame = window.frame;
  window.toolbarStyle = NSWindowToolbarStyleUnified;
  CloudMusicWindowToolbar *toolbar = [[CloudMusicWindowToolbar alloc] initWithIdentifier:@"CloudMusicMainToolbar"];
  window.toolbar = toolbar;
  window.titlebarAppearsTransparent = YES;
  window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
  // Adding a toolbar normally grows the outer window to preserve the content size.
  [window setFrame:frame display:NO];
  NSNotificationCenter *notifications = NSNotificationCenter.defaultCenter;
  [notifications addObserver:toolbar selector:@selector(updateForFullScreen:)
                       name:NSWindowWillEnterFullScreenNotification object:window];
  [notifications addObserver:toolbar selector:@selector(updateForFullScreen:)
                       name:NSWindowDidExitFullScreenNotification object:window];
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value attach;
  if (napi_create_function(env, "attachToolbar", NAPI_AUTO_LENGTH, attachToolbar, NULL, &attach) != napi_ok)
    return NULL;
  registerWindowGlass(env, attach);
  return attach;
}
