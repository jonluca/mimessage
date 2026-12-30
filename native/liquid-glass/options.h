#pragma once

#include <node_api.h>

#include <optional>
#include <variant>

namespace mimessage {

enum class GlassStyle { Regular, Clear };

struct Tint {
  double red, green, blue, alpha;
};

// Unspecified sizes follow the host window. A default frame fills it.
struct Frame {
  double x, y;
  std::optional<double> width, height;
};

struct GlassOptions {
  std::optional<GlassStyle> style;
  std::optional<double> corner_radius;
  std::optional<double> spacing;
  std::optional<Frame> frame;
  // Omitted leaves the tint unchanged, null explicitly removes it.
  std::variant<std::monostate, std::nullptr_t, Tint> tint;
};

// No native objects are modified until the whole argument has been validated.
bool ParseOptions(napi_env env, napi_value value, GlassOptions& options);

}  // namespace mimessage
