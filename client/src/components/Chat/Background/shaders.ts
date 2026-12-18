export const vertexShader = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 position = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = position;
  gl_Position = vec4(position * 2.0 - 1.0, 0.0, 1.0);
}`;

export const fragmentShader = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 color;
uniform sampler2D uTexture;
uniform vec2 uAspect;
uniform vec2 uCover;
uniform float uAlignY;
uniform float uTime;
uniform vec4 uTransport;
uniform float uTransportScale;
uniform float uColorStrength;
uniform vec3 uCloudIce;
uniform vec3 uCloudMint;
uniform vec3 uCloudPearl;
uniform vec2 uMouse;
uniform vec2 uVelocity;
uniform vec4 uWakes[3];
uniform vec4 uRipples[3];
uniform float uPresence;
uniform float uCloudStrength;
uniform float uPointerCloudStrength;
uniform float uCloudRadius;
uniform float uCloudScale;
uniform float uCloudRelief;
uniform float uInkWashStrength;
uniform float uInkScale;
uniform float uInkTurbulence;
uniform sampler2D uInkTrail;
uniform float uInkTrailEnabled;
uniform float uInkAmbient;
uniform float uRippleDuration;
uniform float uRippleSpeed;
uniform float uRippleStrength;
uniform float uRippleWidth;
uniform float uRippleDispersion;
uniform float uRippleRelief;
uniform float uDrift;
uniform float uFlowScale;
uniform float uDetail;
uniform float uSoftness;
uniform float uTextureSoftness;
uniform float uRadius;
uniform float uStrength;
uniform float uSwirl;
uniform float uTrail;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

// Value noise and its analytic gradient, without finite-difference samples.
vec3 field(vec2 p) {
  vec2 cell = floor(p);
  vec2 f = fract(p);
  vec2 w = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 dw = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash(cell);
  float b = hash(cell + vec2(1.0, 0.0));
  float c = hash(cell + vec2(0.0, 1.0));
  float d = hash(cell + vec2(1.0, 1.0));
  float crossTerm = a - b - c + d;
  return vec3(a + (b - a) * w.x + (c - a) * w.y + crossTerm * w.x * w.y,
    dw * (vec2(b - a, c - a) + crossTerm * w.yx));
}

vec2 curl(vec3 n) {
  return vec2(n.z, -n.y);
}

vec3 wake(vec2 center, vec2 velocity, float radius) {
  vec2 delta = (vUv - center) * uAspect;
  float speed = length(velocity);
  if (speed < 0.0001) {
    return vec3(0.0);
  }
  vec2 direction = velocity / max(speed, 0.0001);
  float along = dot(delta, direction);
  vec2 across = delta - direction * along;
  float tail = radius * (1.0 + uTrail * speed * (1.0 - smoothstep(-radius, radius, along)));
  float influence = exp(-2.5 * (dot(across, across) / (radius * radius) + along * along / (tail * tail)));
  vec2 turn = vec2(-delta.y, delta.x) / radius;
  float side = dot(delta, vec2(-direction.y, direction.x)) / radius;
  return vec3((velocity + turn * speed * uSwirl * side) * influence, influence * min(speed, 1.0));
}

vec3 sampleBackground(vec2 uv) {
  uv = uv * uCover + (1.0 - uCover) * vec2(0.5, uAlignY);
  vec2 centered = uv - 0.5;
  uv = mat2(uTransport.x, uTransport.y, -uTransport.y, uTransport.x) * centered *
    uTransportScale + 0.5 + uTransport.zw;
  vec3 pigment = textureLod(uTexture, uv, uTextureSoftness).rgb;
  return clamp(1.0 - (1.0 - pigment) * uColorStrength, 0.0, 1.0);
}

void main() {
  vec2 rippleFlow = vec2(0.0);
  float dispersion = 0.0;
  float rippleMist = 0.0;
  float rippleRelief = 0.0;
  for (int i = 0; i < 3; i++) {
    if (uRipples[i].w < 0.5) {
      continue;
    }
    vec2 delta = (vUv - uRipples[i].xy) * uAspect;
    float distance = length(delta);
    float age = uRipples[i].z;
    float progress = clamp(age / uRippleDuration, 0.0, 1.0);
    float life = (1.0 - progress) * (1.0 - progress) * smoothstep(0.0, 0.07, age);
    float front = (distance - age * uRippleSpeed) / uRippleWidth;
    float ring = exp(-front * front * 1.5) * life;
    rippleFlow += delta / max(distance, 0.0001) * sin(front * 2.4) * ring * uRippleStrength;
    dispersion += ring;
    rippleRelief += front * ring * 1.5;
    rippleMist += exp(-(front - 0.8) * (front - 0.8)) * life * 0.5;
  }
  vec2 p = vUv * uAspect - rippleFlow;
  vec2 travel = vec2(-uTime * 0.55, uTime * 0.32);
  vec3 broad = field(p * uFlowScale + travel);
  vec2 roll = curl(broad);
  vec3 folded = field(p * uFlowScale * 1.85 + roll * 0.65 - travel * 0.72 + 8.3);
  vec2 folds = curl(folded);
  vec3 wisps = field(p * uCloudScale + folds * 0.45 + travel * 0.4 + 17.1);
  vec2 flow = roll * uDrift + folds * uDetail + curl(wisps) * uDetail * 0.3;
  vec3 interaction = wake(uMouse, uVelocity, uRadius);
  for (int i = 0; i < 3; i++) {
    interaction += wake(uWakes[i].xy, uWakes[i].zw, uRadius * 0.85) * 0.35;
  }
  float edge = smoothstep(0.0, 0.16, min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y)));
  vec2 uv = vUv + (flow - interaction.xy * uStrength - rippleFlow) * edge / uAspect;
  vec2 veil = (roll * 0.3 + folds * 0.7) * uSoftness / uAspect;
  vec3 silk = sampleBackground(uv);
  vec3 mist = sampleBackground(uv + veil) * 0.6 + sampleBackground(uv - veil * 1.4) * 0.4;
  float density = smoothstep(0.15, 0.85, folded.x * 0.65 + wisps.x * 0.35);
  vec3 background = mix(silk, mist, (0.3 + density * 0.35));

  float billow = smoothstep(0.18, 0.76, folded.x * 0.65 + wisps.x * 0.35);
  vec2 puffDelta = p - uMouse * uAspect + roll * 0.045;
  float footprint = exp(-2.2 * dot(puffDelta, puffDelta) / (uCloudRadius * uCloudRadius)) * uPresence +
    interaction.z * 0.55;
  float ambient = smoothstep(0.22, 0.8, broad.x * 0.3 + folded.x * 0.5 + wisps.x * 0.2);
  float smoke = ambient * uCloudStrength +
    footprint * (0.35 + billow * 0.65) * uPointerCloudStrength + rippleMist * (0.4 + density * 0.6);
  smoke *= 1.0 - clamp(dispersion * uRippleDispersion, 0.0, 0.85);

  vec2 slope = folded.yz * 0.6 + (folded.yz + wisps.yz * 0.4) * min(footprint, 1.0);
  vec3 normal = normalize(vec3(-slope * uCloudRelief, 1.0));
  float lighting = clamp(dot(normal, normalize(vec3(-0.5, 0.65, 1.0))), 0.0, 1.0);
  float iridescence = smoothstep(0.18, 0.82, broad.x * 0.4 + folded.x * 0.6);
  vec3 tint = mix(uCloudIce, uCloudMint, iridescence);
  tint = mix(tint, uCloudPearl, smoothstep(0.6, 0.92, wisps.x) * 0.45);
  vec3 cloudColor = mix(tint, vec3(1.0), 0.08 + lighting * 0.3);
  vec3 surface = mix(background, cloudColor, clamp(smoke, 0.0, 0.82));
  float relief = rippleRelief * uRippleRelief;
  surface = mix(surface, mix(uCloudIce, uCloudMint, iridescence), clamp(relief * (0.4 + density * 0.6), 0.0, 0.32));
  surface = mix(surface, mix(uCloudPearl, vec3(1.0), 0.55), clamp(-relief, 0.0, 0.3));
  if (uInkWashStrength > 0.0) {
    vec2 inkP = (p - interaction.xy * uStrength * mix(3.0, 0.2, uInkTrailEnabled) - rippleFlow) * uInkScale;
    vec2 wind = vec2(-uTime * 0.19, uTime * 0.13);
    vec2 current = vec2(
      field(inkP * 0.65 + wind + 7.2).x,
      field(inkP * 0.65 - wind * 0.72 + 18.7).x
    );
    vec2 foldedInk = vec2(
      field(inkP + current * uInkTurbulence + wind * 0.42 + 31.4).x,
      field(inkP + current.yx * uInkTurbulence - wind * 0.35 + 53.8).x
    );
    vec2 wetP = inkP + (current - 0.5) * 1.3 + (foldedInk - 0.5) * 2.4;
    float body = field(wetP + wind * 0.2).x;
    float bloom = field(wetP * 2.05 + current * 0.7 + 71.3).x;
    float feather = field(wetP * 4.1 + foldedInk * 0.4 + 29.6).x;
    float wetness = body * 0.5 + bloom * 0.32 + feather * 0.18;
    float coverage = smoothstep(0.32, 0.65, wetness);
    coverage *= 1.0 - clamp(dispersion * 0.45, 0.0, 0.6);
    float blue = smoothstep(0.2, 0.78, body) * 0.85;
    float violet = smoothstep(0.3, 0.73, foldedInk.x * 0.65 + bloom * 0.35) * 0.9;
    float jade = smoothstep(0.25, 0.75, current.y * 0.6 + foldedInk.y * 0.4) * 0.85;
    vec3 absorption = (1.0 - uCloudIce) * blue +
      (1.0 - uCloudPearl) * violet + (1.0 - uCloudMint) * jade;
    vec3 pigment = exp(-absorption * 0.72);
    vec3 paper = mix(vec3(0.992, 0.994, 0.99), background, 0.18);
    vec3 wash = mix(paper, pigment, coverage * 0.88);
    float diffusion = smoothstep(0.25, 0.72, bloom) * (1.0 - coverage) * 0.16;
    wash = mix(wash, mix(uCloudIce, uCloudPearl, foldedInk.x), diffusion);
    if (uInkTrailEnabled > 0.0) {
      vec3 plume = field(p * 13.0 + (foldedInk - 0.5) * 2.0 + wind);
      vec2 bleed = ((current - 0.5) * 0.04 + (foldedInk - 0.5) * 0.035 +
        curl(plume) * 0.012) / uAspect;
      vec2 inkUv = clamp(vUv + bleed, 0.0, 1.0);
      float trace = texture(uInkTrail, inkUv).r;
      vec2 lightOffset = vec2(0.012, -0.018) / uAspect;
      float rim = texture(uInkTrail, clamp(inkUv + lightOffset, 0.0, 1.0)).r -
        texture(uInkTrail, clamp(inkUv - lightOffset, 0.0, 1.0)).r;
      float filaments = smoothstep(0.22, 0.8, plume.x * 0.6 + feather * 0.4);
      vec3 resting = mix(paper, wash, uInkAmbient);
      vec3 shade = mix(vec3(0.48, 0.52, 0.63), pigment, 0.48);
      vec3 stroke = mix(shade, pigment, filaments * 0.65);
      float light = clamp(max(rim, 0.0) * 3.5 + smoothstep(0.72, 0.98, trace) * 0.72, 0.0, 1.0);
      stroke = mix(stroke, vec3(1.0, 0.985, 1.0), light);
      wash = mix(resting, stroke, smoothstep(0.0, 0.85, trace) * (0.6 + filaments * 0.4));
    }
    surface = mix(surface, wash, uInkWashStrength);
  }
  color = vec4(surface, 1.0);
}`;
