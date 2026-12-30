#include "options.h"

#import <AppKit/AppKit.h>
#import <dispatch/dispatch.h>
#import <objc/runtime.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <iterator>

#if __has_include(<AppKit/NSGlassEffectView.h>)
#import <AppKit/NSGlassEffectView.h>
#define MIMESSAGE_HAS_GLASS_SDK 1

API_AVAILABLE(macos(26.0))
@interface MMLiquidGlassState : NSObject
@property(nonatomic, strong) NSGlassEffectContainerView *container;
@property(nonatomic, strong) NSGlassEffectView *glass;
@end

@implementation MMLiquidGlassState
@end
#else
#define MIMESSAGE_HAS_GLASS_SDK 0
#endif

namespace {

using mimessage::Frame;
using mimessage::GlassOptions;
using mimessage::GlassStyle;
using mimessage::Tint;

enum class Operation { Add, Update, Remove };

struct Result {
  bool applied, attached;
  const char *reason = nullptr;
};

const char *SupportFailure() {
#if MIMESSAGE_HAS_GLASS_SDK
  if (@available(macOS 26.0, *)) {
    if (NSClassFromString(@"NSGlassEffectView") && NSClassFromString(@"NSGlassEffectContainerView"))
      return nullptr;
    return "glass-classes-unavailable";
  }
  return "requires-macos-26";
#else
  return "requires-xcode-26-sdk";
#endif
}

#if MIMESSAGE_HAS_GLASS_SDK

static const void *kStateKey = &kStateKey;
constexpr auto kFill = NSViewWidthSizable | NSViewHeightSizable;

// Electron supplies a view address. Look it up by identity so an update
// racing with window destruction never sends a message to a released view.
NSView *FindView(void *address) {
  for (NSWindow *window in NSApp.windows) {
    NSView *view = window.contentView;
    if ((__bridge void *)view == address) return view;
  }
  return nil;
}

void SetFrame(NSView *view, const Frame &frame) {
  NSView *host = view.superview;
  NSRect bounds = host.bounds;
  CGFloat width = frame.width.value_or(std::max<CGFloat>(0, NSWidth(bounds) - frame.x));
  CGFloat height = frame.height.value_or(std::max<CGFloat>(0, NSHeight(bounds) - frame.y));
  // Frame offsets are measured from the top left in renderer coordinates.
  CGFloat y = host.flipped ? NSMinY(bounds) + frame.y : NSMaxY(bounds) - frame.y - height;
  view.frame = NSMakeRect(NSMinX(bounds) + frame.x, y, width, height);

  NSAutoresizingMaskOptions mask = NSViewNotSizable;
  if (!frame.width) mask |= NSViewWidthSizable;
  if (!frame.height)
    mask |= NSViewHeightSizable;
  else if (!host.flipped)
    mask |= NSViewMinYMargin;
  view.autoresizingMask = mask;
}

MMLiquidGlassState *Attach(NSView *view) API_AVAILABLE(macos(26.0)) {
  MMLiquidGlassState *state = [MMLiquidGlassState new];
  state.container = [[NSGlassEffectContainerView alloc] initWithFrame:view.frame];
  state.container.autoresizingMask = kFill;
  NSView *content = [[NSView alloc] initWithFrame:state.container.bounds];
  content.autoresizingMask = kFill;
  state.container.contentView = content;
  state.glass = [[NSGlassEffectView alloc] initWithFrame:content.bounds];
  [content addSubview:state.glass];
  [view.superview addSubview:state.container positioned:NSWindowBelow relativeTo:view];
  objc_setAssociatedObject(view.window, kStateKey, state, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
  return state;
}

Result Apply(NSView *view, Operation operation, const GlassOptions &options)
    API_AVAILABLE(macos(26.0)) {
  if (!view.window || !view.superview) return {false, false, "window-not-ready"};
  MMLiquidGlassState *state = objc_getAssociatedObject(view.window, kStateKey);
  if (operation == Operation::Add) {
    if (state) return {false, true, "already-attached"};
    state = Attach(view);
  } else if (!state) {
    return {false, false, "not-attached"};
  } else if (operation == Operation::Remove) {
    [state.container removeFromSuperview];
    objc_setAssociatedObject(view.window, kStateKey, nil, OBJC_ASSOCIATION_ASSIGN);
    return {true, false};
  }

  if (options.spacing) state.container.spacing = *options.spacing;
  if (options.style) {
    state.glass.style = *options.style == GlassStyle::Clear ? NSGlassEffectViewStyleClear
                                                            : NSGlassEffectViewStyleRegular;
  }
  if (options.corner_radius) state.glass.cornerRadius = *options.corner_radius;
  if (const auto *tint = std::get_if<Tint>(&options.tint)) {
    state.glass.tintColor = [NSColor colorWithSRGBRed:tint->red
                                                green:tint->green
                                                 blue:tint->blue
                                                alpha:tint->alpha];
  } else if (std::holds_alternative<std::nullptr_t>(options.tint)) {
    state.glass.tintColor = nil;
  }
  if (options.frame) SetFrame(state.glass, *options.frame);
  return {true, true};
}

#endif

void SetBoolean(napi_env env, napi_value object, const char *name, bool value) {
  napi_value js_value;
  napi_get_boolean(env, value, &js_value);
  napi_set_named_property(env, object, name, js_value);
}

void SetString(napi_env env, napi_value object, const char *name, const char *value) {
  napi_value js_value;
  napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &js_value);
  napi_set_named_property(env, object, name, js_value);
}

napi_value Support(napi_env env, napi_callback_info) {
  const char *reason = SupportFailure();
  napi_value result;
  napi_create_object(env, &result);
  SetBoolean(env, result, "supported", !reason);
  SetString(env, result, "minimumSystemVersion", "26.0");
  if (reason) SetString(env, result, "reason", reason);
  return result;
}

void *WindowHandle(napi_env env, napi_value handle) {
  bool buffer;
  void *data;
  size_t length;
  if (napi_is_buffer(env, handle, &buffer) != napi_ok || !buffer ||
      napi_get_buffer_info(env, handle, &data, &length) != napi_ok || !data ||
      length != sizeof(void *)) {
    napi_throw_type_error(env, nullptr,
                          "windowHandle must be the Buffer returned by getNativeWindowHandle()");
    return nullptr;
  }
  void *address;
  std::memcpy(&address, data, sizeof(address));
  if (!address || reinterpret_cast<uintptr_t>(address) % alignof(void *)) {
    napi_throw_type_error(env, nullptr, "windowHandle contains an invalid native pointer");
    return nullptr;
  }
  return address;
}

template <Operation operation>
napi_value Mutate(napi_env env, napi_callback_info info) {
  napi_value args[2];
  size_t count = std::size(args);
  if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok) return nullptr;
  void *address = WindowHandle(env, args[0]);
  if (!address) return nullptr;
  GlassOptions options;
  if constexpr (operation == Operation::Add) {
    options.style = GlassStyle::Regular;
    options.spacing = options.corner_radius = 0;
    options.frame = Frame{};
  }
  if (operation != Operation::Remove && !ParseOptions(env, args[1], options)) return nullptr;

  const char *failure = SupportFailure();
  __block Result result{false, false, failure};
#if MIMESSAGE_HAS_GLASS_SDK
  if (@available(macOS 26.0, *)) {
    if (!failure) {
      dispatch_block_t work = ^{
        @autoreleasepool {
          result = Apply(FindView(address), operation, options);
        }
      };
      if ([NSThread isMainThread])
        work();
      else
        dispatch_sync(dispatch_get_main_queue(), work);
    }
  }
#endif

  napi_value object;
  napi_create_object(env, &object);
  SetBoolean(env, object, "supported", !failure);
  SetBoolean(env, object, "applied", result.applied);
  SetBoolean(env, object, "attached", result.attached);
  if (result.reason) SetString(env, object, "reason", result.reason);
  return object;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"support", nullptr, Support, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"add", nullptr, Mutate<Operation::Add>, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"update", nullptr, Mutate<Operation::Update>, nullptr, nullptr, nullptr, napi_default,
       nullptr},
      {"remove", nullptr, Mutate<Operation::Remove>, nullptr, nullptr, nullptr, napi_default,
       nullptr},
  };
  napi_define_properties(env, exports, std::size(properties), properties);
  return exports;
}

}  // namespace

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
