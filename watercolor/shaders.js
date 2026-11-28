// WGSL de la demo de acuarela.

// Uniforms compartidos por el fondo y las pinceladas (256 bytes).
const common = /* wgsl */ `
struct Uniforms {
    viewProj : mat4x4f,
    view : mat4x4f,
    lightViewProj : mat4x4f,
    cameraPos : vec4f,     // w = inicio de la niebla
    lightDir : vec4f,      // hacia la luz; w = fin de la niebla
    viewport : vec2f,
    focalPx : f32,         // píxeles por unidad a distancia 1
    time : f32,
    nearFar : vec2f,
    variants : f32,        // variantes de pincel en el atlas
    sizeScale : f32,
};

@group(0) @binding(0) var<uniform> u : Uniforms;

const PAPER = vec3f(0.94, 0.9, 0.82);

fn hash2(p : vec2f) -> f32 {
    return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453);
}

fn valueNoise(p : vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let s = f * f * (3.0 - 2.0 * f);
    let a = hash2(i);
    let b = hash2(i + vec2f(1.0, 0.0));
    let c = hash2(i + vec2f(0.0, 1.0));
    let d = hash2(i + vec2f(1.0, 1.0));
    return mix(mix(a, b, s.x), mix(c, d, s.x), s.y);
}

// Grano del papel, en píxeles de pantalla (no se mueve con la cámara).
fn paperGrain(px : vec2f) -> f32 {
    return valueNoise(px * 0.45) * 0.5 + valueNoise(px * 0.11) * 0.3 + valueNoise(px * 0.025) * 0.2;
}
`;

// ---------------------------------------------------------------------------
// 1) Pasada de profundidad: los triángulos solo escriben profundidad. Se usa
//    dos veces: desde la cámara (oclusión) y desde la luz (sombras).
export const depthShader = /* wgsl */ `
@group(0) @binding(0) var<uniform> viewProj : mat4x4f;

@vertex
fn vertexMain(@location(0) position : vec3f) -> @builtin(position) vec4f {
    return viewProj * vec4f(position, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 2) Fondo: papel con grano y una viñeta suave.
export const paperShader = common + /* wgsl */ `
@vertex
fn vertexMain(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {
    var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
    return vec4f(p[i], 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) pos : vec4f) -> @location(0) vec4f {
    let uv = pos.xy / u.viewport;
    let vignette = 1.0 - 0.18 * pow(length(uv - 0.5) * 1.3, 2.0);
    let col = PAPER * (0.94 + 0.08 * paperGrain(pos.xy)) * vignette;
    return vec4f(col, 1.0);
}
`;

// ---------------------------------------------------------------------------
// 3) Pinceladas: un quad instanciado por VÉRTICE de la escena.
//    Todo (visibilidad, luz, sombra, tamaño, giro) se decide por vértice en el
//    vertex shader; el fragment shader solo estampa la textura del pincel.
export const strokeShader = common + /* wgsl */ `
struct Stroke {
    position : vec3f,
    seed : f32,
    normal : vec3f,
    size : f32,
    color : vec4f,
};

@group(0) @binding(1) var<storage, read> strokes : array<Stroke>;
@group(0) @binding(2) var<storage, read> order : array<u32>;   // índices ordenados de lejos a cerca
@group(0) @binding(3) var sceneDepth : texture_depth_2d;
@group(0) @binding(4) var shadowMap : texture_depth_2d;
@group(0) @binding(5) var brushAtlas : texture_2d<f32>;
@group(0) @binding(6) var brushSampler : sampler;

struct VertexOut {
    @builtin(position) position : vec4f,
    @location(0) uv : vec2f,
    @location(1) color : vec4f,
    @location(2) @interpolate(flat) variant : f32,
};

fn hash(n : f32) -> f32 {
    return fract(sin(n) * 43758.5453123);
}

fn loadDepth(t : texture_depth_2d, uv : vec2f) -> f32 {
    let dims = vec2i(textureDimensions(t));
    let p = clamp(vec2i(uv * vec2f(dims)), vec2i(0), dims - 1);
    return textureLoad(t, p, 0);
}

// Profundidad del depth buffer (0..1, no lineal) -> distancia a la cámara.
fn linearDepth(d : f32) -> f32 {
    let n = u.nearFar.x;
    let f = u.nearFar.y;
    return n * f / (f - d * (f - n));
}

@vertex
fn vertexMain(
    @builtin(vertex_index) vi : u32,
    @builtin(instance_index) ii : u32
) -> VertexOut {
    var out : VertexOut;
    // Posición fuera del recorte: así "descartamos" una pincelada entera.
    out.position = vec4f(2.0, 2.0, 2.0, 1.0);
    out.uv = vec2f(0.0);
    out.color = vec4f(0.0);
    out.variant = 0.0;

    let s = strokes[order[ii]];
    let clip = u.viewProj * vec4f(s.position, 1.0);
    if (clip.w <= u.nearFar.x) { return out; }
    let ndc = clip.xyz / clip.w;
    if (any(abs(ndc.xy) > vec2f(1.15))) { return out; }

    let n = normalize(s.normal);
    let toCamera = normalize(u.cameraPos.xyz - s.position);
    if (dot(n, toCamera) < -0.15) { return out; }

    // ---- Oclusión: ¿hay un triángulo delante de este vértice?
    // Comparamos la distancia del vértice con el depth buffer de los triángulos,
    // con un margen para que la propia superficie no se tape a sí misma.
    let screenUv = ndc.xy * vec2f(0.5, -0.5) + 0.5;
    let sceneZ = linearDepth(loadDepth(sceneDepth, screenUv));
    if (clip.w > sceneZ + 0.04 + 0.012 * clip.w) { return out; }

    // ---- Luz: lambert + sombra, ambas POR VÉRTICE.
    // Si el vértice está en sombra, toda su pincelada cambia de color: ese es
    // el "pseudopíxel" de la técnica.
    let L = normalize(u.lightDir.xyz);
    let lc = u.lightViewProj * vec4f(s.position + n * 0.05, 1.0);
    let lightUv = lc.xy * vec2f(0.5, -0.5) + 0.5;
    var lit = 1.0;
    if (all(lightUv > vec2f(0.0)) && all(lightUv < vec2f(1.0))) {
        lit = select(0.0, 1.0, lc.z <= loadDepth(shadowMap, lightUv) + 0.003);
    }
    let diffuse = max(dot(n, L), 0.0) * lit;

    // Sombras frías y violáceas, luces cálidas: muy de acuarela.
    let shadowTint = vec3f(0.45, 0.47, 0.72);
    let lightTint = vec3f(1.1, 1.02, 0.9);
    var col = s.color.rgb * mix(shadowTint, lightTint, smoothstep(0.0, 0.55, diffuse));

    // Cara nocturna del planeta: la vertical local es la dirección desde el centro.
    let up = normalize(s.position);
    let daylight = smoothstep(-0.3, 0.12, dot(up, L));
    col = mix(col * vec3f(0.36, 0.4, 0.68), col, daylight);

    // Niebla hacia el color del papel con la distancia.
    let fog = smoothstep(u.cameraPos.w, u.lightDir.w, clip.w);
    col = mix(col, PAPER, fog * 0.75);

    // ---- Tamaño: perspectiva + las lejanas un poco más pequeñas + algo de azar.
    var px = s.size * u.focalPx / clip.w;
    px *= mix(1.0, 0.7, fog);
    px *= (0.75 + 0.5 * hash(s.seed * 91.7 + 3.1)) * u.sizeScale;
    px = clamp(px, 2.0, u.viewport.y * 0.12);
    let aspect = 2.0 + 0.9 * (hash(s.seed * 13.1 + 7.7) - 0.5);

    // ---- Giro: la pincelada sigue el contorno (perpendicular a la normal
    // proyectada en pantalla), con un poco de azar.
    let nv = (u.view * vec4f(n, 0.0)).xy;
    let angle = atan2(nv.y, nv.x) + 1.5707963 + (hash(s.seed * 5.3 + 1.9) - 0.5) * 1.3;
    let c = cos(angle);
    let sn = sin(angle);

    var corners = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
    let corner = corners[vi];
    let q = corner * vec2f(px * aspect, px) * 0.5;
    let r = vec2f(c * q.x - sn * q.y, sn * q.x + c * q.y);
    let offset = r * 2.0 / u.viewport;

    out.position = vec4f(clip.xy + offset * clip.w, 0.0, clip.w);
    out.uv = corner * 0.5 + 0.5;
    out.color = vec4f(col, 0.78 + 0.2 * hash(s.seed * 3.7 + 0.3));
    out.variant = floor(hash(s.seed * 7.31 + 0.5) * u.variants);
    return out;
}

@fragment
fn fragmentMain(in : VertexOut) -> @location(0) vec4f {
    let x = (in.variant + 0.03 + in.uv.x * 0.94) / u.variants;
    let brush = textureSample(brushAtlas, brushSampler, vec2f(x, in.uv.y));
    let a = brush.a * in.color.a;
    if (a < 0.01) { discard; }
    // Borde más oscuro (pigmento acumulado) + grano del papel.
    let grain = paperGrain(in.position.xy);
    let col = in.color.rgb * (1.0 - 0.28 * brush.r) * (0.9 + 0.14 * grain);
    return vec4f(col, a);
}
`;
