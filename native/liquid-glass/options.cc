#include "options.h"

#include <cmath>
#include <string>

namespace mimessage {
namespace {

bool Invalid(napi_env env, const char* reason) {
  napi_throw_type_error(env, nullptr, reason);
  return false;
}

bool IsObject(napi_env env, napi_value value) {
  napi_valuetype type;
  bool array;
  return napi_typeof(env, value, &type) == napi_ok && type == napi_object &&
         napi_is_array(env, value, &array) == napi_ok && !array;
}

bool Equals(napi_env env, napi_value value, const char* name) {
  napi_value expected;
  bool equal;
  return napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &expected) ==
             napi_ok &&
         napi_strict_equals(env, value, expected, &equal) == napi_ok && equal;
}

// A throwing getter must abort the mutation and keep its original exception.
bool Property(napi_env env, napi_value object, const char* name,
              napi_value& value, napi_valuetype& type) {
  return napi_get_named_property(env, object, name, &value) == napi_ok &&
         napi_typeof(env, value, &type) == napi_ok;
}

bool Number(napi_env env, napi_value object, const char* name,
            std::optional<double>& result) {
  napi_value value;
  napi_valuetype type;
  if (!Property(env, object, name, value, type)) return false;
  if (type == napi_undefined) return true;
  double number;
  if (napi_get_value_double(env, value, &number) != napi_ok ||
      !std::isfinite(number)) {
    return Invalid(env,
                   (std::string(name) + " must be a finite number").c_str());
  }
  result = number;
  return true;
}

bool ParseTint(napi_env env, napi_value value, GlassOptions& options) {
  if (!IsObject(env, value))
    return Invalid(env, "tintColor must be null or an object");
  std::optional<double> red, green, blue, alpha;
  if (!Number(env, value, "red", red) || !Number(env, value, "green", green) ||
      !Number(env, value, "blue", blue) || !Number(env, value, "alpha", alpha))
    return false;
  if (!red || !green || !blue)
    return Invalid(env, "tintColor requires red, green, and blue");
  for (double component : {*red, *green, *blue, alpha.value_or(1)}) {
    if (component < 0 || component > 1)
      return Invalid(env, "tintColor components must be between 0 and 1");
  }
  options.tint = Tint{*red, *green, *blue, alpha.value_or(1)};
  return true;
}

bool ParseFrame(napi_env env, napi_value value, GlassOptions& options) {
  if (!IsObject(env, value))
    return Invalid(env, "frame must be null or an object");
  std::optional<double> x, y, width, height;
  if (!Number(env, value, "x", x) || !Number(env, value, "y", y) ||
      !Number(env, value, "width", width) ||
      !Number(env, value, "height", height))
    return false;
  if (x.value_or(0) < 0 || y.value_or(0) < 0 || width.value_or(1) <= 0 ||
      height.value_or(1) <= 0)
    return Invalid(
        env,
        "frame x/y must be non-negative and width/height must be positive");
  options.frame = Frame{x.value_or(0), y.value_or(0), width, height};
  return true;
}

}  // namespace

bool ParseOptions(napi_env env, napi_value value, GlassOptions& options) {
  napi_valuetype type;
  if (!value) return true;
  if (napi_typeof(env, value, &type) != napi_ok) return false;
  if (type == napi_undefined || type == napi_null) return true;
  if (!IsObject(env, value)) return Invalid(env, "options must be an object");

  napi_value property;
  if (!Property(env, value, "style", property, type)) return false;
  if (type != napi_undefined) {
    if (Equals(env, property, "regular"))
      options.style = GlassStyle::Regular;
    else if (Equals(env, property, "clear"))
      options.style = GlassStyle::Clear;
    else
      return Invalid(env, "style must be \"regular\" or \"clear\"");
  }
  if (!Property(env, value, "tintColor", property, type)) return false;
  if (type == napi_null)
    options.tint = nullptr;
  else if (type != napi_undefined && !ParseTint(env, property, options))
    return false;

  if (!Number(env, value, "cornerRadius", options.corner_radius) ||
      !Number(env, value, "spacing", options.spacing))
    return false;
  if (options.corner_radius.value_or(0) < 0 || options.spacing.value_or(0) < 0)
    return Invalid(env, "cornerRadius and spacing must be non-negative");

  if (!Property(env, value, "frame", property, type)) return false;
  if (type == napi_null)
    options.frame = Frame{};
  else if (type != napi_undefined && !ParseFrame(env, property, options))
    return false;
  return true;
}

}  // namespace mimessage
