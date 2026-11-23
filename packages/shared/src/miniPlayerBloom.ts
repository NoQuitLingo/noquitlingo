/** Both renderers share the cover-local Bloom and its strength. The host
 * supplies the backdrop: an opaque Web surface or a native mobile plate. */
export const MINI_PLAYER_BLOOM_STRENGTH = 2.5;
export const MINI_PLAYER_BLOOM_INITIAL_TIME = 8.3;
export type BloomRgb = [number, number, number];
export type BloomPalette = { color: BloomRgb; fog: BloomRgb };

function hsl(rgb: readonly number[]): BloomRgb {
  const [r, g, b] = rgb.map((v) => v / 255);
  const high = Math.max(r, g, b),
    low = Math.min(r, g, b);
  const delta = high - low,
    light = (high + low) / 2;
  let hue = 0;
  if (delta) {
    hue =
      high === r
        ? ((g - b) / delta) % 6
        : high === g
          ? (b - r) / delta + 2
          : (r - g) / delta + 4;
  }
  return [
    (((hue * 60) % 360) + 360) % 360,
    delta ? delta / (1 - Math.abs(2 * light - 1)) : 0,
    light,
  ];
}

function rgb(h: number, s: number, l: number): BloomRgb {
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((offset) => {
    const k = (h / 30 + offset) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  }) as BloomRgb;
}

/** Input is a small RGBA thumbnail (normally 24x24), sampled once per artwork.
 * Dominant hue ignores near-white/black pixels; monochrome art uses its mean. */
export function getBloomPalette(pixels: ArrayLike<number>): BloomPalette {
  const bins = new Map<number, { weight: number; total: number[] }>();
  const total = [0, 0, 0];
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const sample = [pixels[i], pixels[i + 1], pixels[i + 2]];
    sample.forEach((v, j) => {
      total[j] += v;
    });
    count++;
    const [h, s, l] = hsl(sample);
    if (s < 0.12 || l < 0.09 || l > 0.92) continue;
    const key = Math.floor(h / 24);
    const bin = bins.get(key) ?? { weight: 0, total: [0, 0, 0] };
    const weight = 0.3 + s;
    bin.weight += weight;
    sample.forEach((v, j) => {
      bin.total[j] += v * weight;
    });
    bins.set(key, bin);
  }
  const average = count ? total.map((v) => v / count) : [135, 153, 167];
  const dominant = [...bins.values()].sort((a, b) => b.weight - a.weight)[0];
  const color = dominant
    ? dominant.total.map((v) => v / dominant.weight)
    : average;
  const [h, s, l] = hsl(color);
  const fogLight = Math.max(
    0.2,
    Math.min(0.74, 0.04 + 0.88 * (l * 0.55 + hsl(average)[2] * 0.45)),
  );
  return {
    color: color.map((v) => v / 255) as BloomRgb,
    fog: rgb(h, Math.min(0.48, s * 0.58), fogLight),
  };
}

/** Preserves aspect ratio and bounds even very tall/wide artwork. */
export function getBloomTextureSize(width: number, height: number) {
  const scale = Math.min(
    48 / Math.min(width, height),
    256 / Math.max(width, height),
    1,
  );
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Top-left scene coordinates; artwork UVs are bottom-left, matching the prototype.
// The adapters implement artwork(uv) and softArtwork(uv) using their own textures.
export const BLOOM_SHADER_UNIFORMS = `
uniform vec2 uSize;
uniform vec4 uCover;
uniform vec2 uArtworkScale;
uniform vec3 uColor;
uniform vec3 uSurfaceColor;
uniform float uTime;
uniform float uStrength;
`;

export const BLOOM_SHADER_CORE = `
vec2 coverUv(vec2 p) {
 return clamp((p/50.-.5)*uArtworkScale+.5,vec2(.001),vec2(.999));
}
float coverInside(vec2 p) {
 vec2 box=abs(p-vec2(25.))-vec2(13.);
 return 12.-length(max(box,vec2(0.)))-min(max(box.x,box.y),0.);
}
vec4 bloom(vec2 point) {
 float scale=max(uCover.z/50.,.01);
 vec2 local=vec2((point.x-uCover.x)/scale,50.-(point.y-uCover.y)/scale);
 vec3 weights=vec3(.2126,.7152,.0722);
 // Keep the page surface untouched; artwork color belongs only to the tail.
 float strength=clamp(uStrength,0.,1.);
 float gain=strength*(2.-strength);
 float tailX=max(local.x-50.,0.);
 float moving=smoothstep(0.,16.,tailX);
 float travel=tailX*.055-uTime*1.3;
 vec2 plumePoint=local-vec2(0.,moving*1.4*sin(travel));
 float distance=max(-coverInside(plumePoint),0.);
 float breath=.5+.5*sin(travel+local.y*.065);
 float boost=1.+clamp(uStrength-1.,0.,3.);
 float reach=(8.+gain*(10.5+2.*breath))*boost;
 float halo=exp(-distance*distance/(reach*reach))*gain*boost*(.22+.06*breath);
 halo+=exp(-distance*distance/(reach*reach*.20))*gain*.18;
 halo*=1.-.26*moving*(.5+.5*sin(travel+local.y*.11));
 halo=min(halo*(1.-smoothstep(28.,45.,distance/boost)),1.);
 // Work in cover-sized coordinates so small and large bars share the same fade.
 // Even at maximum strength the tail ends before the control area.
 float fadeEnd=min(160.,max(82.,(uSize.x-uCover.x)/scale*.50));
 halo*=1.-smoothstep(50.,fadeEnd,local.x);
 float y=clamp(plumePoint.y,3.,47.);
 vec3 sampled=(softArtwork(coverUv(vec2(18.,y)))+softArtwork(coverUv(vec2(32.,y)))+softArtwork(coverUv(vec2(44.,y))))/3.;
 vec3 trail=mix(uColor,mix(sampled,artwork(coverUv(vec2(36.,y))),.60),.72);
 vec3 backdrop=uSurfaceColor;
 float backdropLight=dot(backdrop,weights), pigmentLight=dot(trail,weights);
 float target=backdropLight>.5?min(pigmentLight,max(.08,backdropLight-.40)):max(pigmentLight,min(.92,backdropLight+.40));
 target=mix(pigmentLight,target,1.-smoothstep(.18,.55,length(trail-backdrop)));
 if(target<pigmentLight) trail*=target/max(pigmentLight,.001);
 else trail=mix(trail,vec3(1.),(target-pigmentLight)/max(1.-pigmentLight,.001));
 return vec4(clamp(trail,0.,1.)*halo,halo);
}
`;

export const BLOOM_WEBGL_FRAGMENT = `precision highp float;
varying vec2 vUv;
${BLOOM_SHADER_UNIFORMS}
uniform sampler2D uArtwork;
uniform sampler2D uSoftArtwork;
vec3 artwork(vec2 uv) { vec4 c=texture2D(uArtwork,uv); return mix(uSurfaceColor,c.rgb,c.a); }
vec3 softArtwork(vec2 uv) { vec4 c=texture2D(uSoftArtwork,uv); return mix(uSurfaceColor,c.rgb,c.a); }
${BLOOM_SHADER_CORE}
void main() {
 vec4 tail=bloom(vec2(vUv.x,1.-vUv.y)*uSize);
 gl_FragColor=vec4(tail.rgb+uSurfaceColor*(1.-tail.a),1.);
}
`;

export const BLOOM_SKSL = `
${BLOOM_SHADER_UNIFORMS}
uniform shader uArtwork;
uniform shader uSoftArtwork;
uniform float2 uOrigin;
uniform float2 uImageSize;
uniform float2 uSoftImageSize;
float3 artwork(float2 uv) { half4 c=uArtwork.eval(float2(uv.x,1.-uv.y)*uImageSize); return c.rgb+uSurfaceColor*(1.-c.a); }
float3 softArtwork(float2 uv) { half4 c=uSoftArtwork.eval(float2(uv.x,1.-uv.y)*uSoftImageSize); return c.rgb+uSurfaceColor*(1.-c.a); }
${BLOOM_SHADER_CORE}
half4 main(float2 point) { return half4(bloom(point-uOrigin)); }
`.replace(/\bvec([234])\b/g, "float$1");
