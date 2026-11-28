# WebGPU Shaders

[🚀 **Live Demo — Sphere**](https://heikkidev.github.io/webgpu-shaders/)

[🎨 **Live Demo — Watercolor planet**](https://heikkidev.github.io/webgpu-shaders/watercolor/)

A learning project for exploring WebGPU and WGSL from scratch. It has two demos:

* **Sphere** (root) — a fullscreen fragment shader that creates and lights a
  sphere using math, with real-time animation.
* **Watercolor planet** (`watercolor/`) — a painterly renderer that draws every
  vertex of a small planet as a brush stroke.

## Running it

WebGPU requires a supporting browser (Chrome/Edge 113+, or Safari 18+) and the
files must be served over HTTP (ES modules won't load from `file://`).

```bash
python3 -m http.server 8000

# then open http://localhost:8000              (sphere)
#        or http://localhost:8000/watercolor/  (watercolor planet)
```

## Sphere demo: how it works

| File                 | Role                                   |
| -------------------- | -------------------------------------- |
| `index.html`         | Canvas + module entry point            |
| `styles.css`         | Fullscreen canvas layout               |
| `src/main.js`        | WebGPU setup, uniforms and render loop |
| `src/shader-code.js` | WGSL vertex + fragment shaders         |

The vertex stage draws a single oversized triangle covering the screen, so all
the interesting work happens in the fragment shader. A uniform buffer provides
the canvas `resolution` and elapsed `time`, updated every frame.

## Current achievements

* ✅ WebGPU initialization: adapter, device, canvas context and preferred format
* ✅ Render pipeline with WGSL vertex + fragment entry points
* ✅ Fullscreen triangle trick (3 vertices, no vertex buffer)
* ✅ Uniform buffer with resolution and time
* ✅ Animation loop via `requestAnimationFrame`
* ✅ Responsive canvas that follows window resizes
* ✅ Aspect-ratio correction so shapes aren't stretched
* ✅ Procedural sphere derived from `x² + y² + z² = 1`
* ✅ Per-pixel surface normals
* ✅ Animated directional light
* ✅ Basic lighting using the dot product

## Watercolor demo (`watercolor/`)

[🎨 **Live Demo**](https://heikkidev.github.io/webgpu-shaders/watercolor/)

A painterly renderer where **vertices, not triangles, are drawn**: every vertex
becomes one camera-facing brush stroke (an instanced quad textured from a
procedural brush atlas). Strokes are sorted far → near on the CPU each frame
(16-bit counting sort), so nearer strokes paint over farther ones. Inspired by
the renderer of [albacanteror/navidad26](https://github.com/albacanteror/navidad26).

**Controls:** drag to orbit, mouse wheel to zoom, and the *Tamaño* slider scales
the strokes.

Triangles are never shown. They are only rendered into two depth buffers:

* from the camera → a vertex hidden behind a triangle drops its stroke (occlusion)
* from the light → a shadow map; a shadowed vertex paints its whole stroke in a
  cooler colour (lighting is per vertex, like a "pseudo-pixel")

Stroke size follows perspective (with a little extra shrink in the distance),
rotation follows the screen-space normal so strokes wrap around shapes, and the
fragment shader darkens the stroke rim and adds paper grain.

The world is a small planet: a displaced icosphere coloured by height (sea,
sand, grass, rock, snow), with a sun orbiting it for a day/night cycle. Trees and
objects are built standing on +Y and then rotated onto the planet's local up.

Each frame:

1. Triangles → shadow map, from the sun (orthographic)
2. Triangles → depth buffer, from the camera
3. CPU: sort the vertices far → near and upload the order
4. Paper background, then one instanced stroke per vertex, in that order
   (alpha blending, no depth test)

| File                     | Role                                                       |
| ------------------------ | ---------------------------------------------------------- |
| `watercolor/index.html`  | Canvas, HUD and stroke-size slider                         |
| `watercolor/main.js`     | Passes, far→near sort, orbit camera                        |
| `watercolor/shaders.js`  | Depth pass, paper background, stroke vertex/fragment       |
| `watercolor/geometry.js` | Terrain planet, trees/objects placed on its surface        |
| `watercolor/brush.js`    | Procedural brush-stroke atlas with mipmaps                 |
| `watercolor/math.js`     | Vectors, 4x4 matrices and a seeded RNG                     |

## What's next

* 🖱️ **Mouse interaction** — pass mouse position from JavaScript to the shader
* 🎯 **Object interaction** — detect whether a click is inside the sphere's projection
* 🎨 **Colored sphere** — replace the grayscale output with color
* 💡 **Better lighting** — add some light to the dark side of the sphere
* ✨ **Reflections** — make the sphere look shiny
* 🔷 **More shapes** — experiment with other shapes using math
* 🌀 **Shader effects** — experiment with noise, gradients and distortion
