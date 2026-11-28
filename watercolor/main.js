// Render "acuarela" por vértices, en WebGPU.
//
// Cada frame:
//   1. Triángulos -> shadow map (desde la luz)       } los triángulos nunca se
//   2. Triángulos -> depth buffer (desde la cámara)  } ven, solo dan oclusión
//   3. CPU: ordenar los vértices por distancia, de lejos a cerca
//   4. Papel de fondo + una pincelada por vértice, en ese orden: las cercanas
//      se pintan encima de las lejanas (algoritmo del pintor).

import { depthShader, paperShader, strokeShader } from "./shaders.js";
import { buildScene, PLANET_RADIUS } from "./geometry.js";
import { createBrushTexture } from "./brush.js";
import { perspective, ortho, lookAt, multiply, normalize, sub } from "./math.js";

const canvas = document.getElementById("canvas");
const info = document.getElementById("info");

if (!navigator.gpu) {
    info.textContent = "Este navegador no soporta WebGPU.";
    throw new Error("WebGPU is not supported");
}
const adapter = await navigator.gpu.requestAdapter();
if (!adapter) {
    info.textContent = "No se encontró un adaptador de GPU.";
    throw new Error("No GPU adapter found");
}
const device = await adapter.requestDevice();
const context = canvas.getContext("webgpu");
const format = navigator.gpu.getPreferredCanvasFormat();
context.configure({ device, format, alphaMode: "opaque" });

const NEAR = 0.1;
const FAR = 60;
const BRUSH_VARIANTS = 8;
const SHADOW_SIZE = 2048;

// ---------------------------------------------------------------------------
// Escena -> buffers
const scene = buildScene();
const N = scene.count;

// Cada pincelada: position(3) seed(1) normal(3) size(1) color(4) = 12 floats
const strokeData = new Float32Array(N * 12);
for (let i = 0; i < N; i++) {
    const o = i * 12;
    strokeData.set(scene.positions.subarray(i * 3, i * 3 + 3), o);
    strokeData[o + 3] = scene.seeds[i];
    strokeData.set(scene.normals.subarray(i * 3, i * 3 + 3), o + 4);
    strokeData[o + 7] = scene.sizes[i];
    strokeData.set(scene.colors.subarray(i * 3, i * 3 + 3), o + 8);
}

const createBuffer = (data, usage) => {
    const buffer = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
};
const strokeBuffer = createBuffer(strokeData, GPUBufferUsage.STORAGE);
const orderBuffer = device.createBuffer({ size: N * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
const positionBuffer = createBuffer(scene.positions, GPUBufferUsage.VERTEX);
const indexBuffer = createBuffer(scene.indices, GPUBufferUsage.INDEX);

const uniformBuffer = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
const cameraDepthUniform = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
const lightDepthUniform = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

const brushTexture = createBrushTexture(device, BRUSH_VARIANTS);
const brushSampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear"
});

const shadowTexture = device.createTexture({
    size: [SHADOW_SIZE, SHADOW_SIZE],
    format: "depth32float",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
});

// ---------------------------------------------------------------------------
// Pipelines
const depthModule = device.createShaderModule({ code: depthShader });
const depthPipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: {
        module: depthModule,
        entryPoint: "vertexMain",
        buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }]
    },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" }
});

const paperModule = device.createShaderModule({ code: paperShader });
const paperPipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: paperModule, entryPoint: "vertexMain" },
    fragment: { module: paperModule, entryPoint: "fragmentMain", targets: [{ format }] },
    primitive: { topology: "triangle-list" }
});

const strokeModule = device.createShaderModule({ code: strokeShader });
const strokePipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: strokeModule, entryPoint: "vertexMain" },
    fragment: {
        module: strokeModule,
        entryPoint: "fragmentMain",
        targets: [{
            format,
            blend: {
                color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
                alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" }
            }
        }]
    },
    // Sin depth test: el orden lo decide el ordenado de lejos a cerca.
    primitive: { topology: "triangle-strip" }
});

const cameraDepthBindGroup = device.createBindGroup({
    layout: depthPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: cameraDepthUniform } }]
});
const lightDepthBindGroup = device.createBindGroup({
    layout: depthPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: lightDepthUniform } }]
});
const paperBindGroup = device.createBindGroup({
    layout: paperPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuffer } }]
});

// El depth buffer de la cámara depende del tamaño del canvas: se recrea al redimensionar.
let sceneDepthTexture = null;
let strokeBindGroup = null;

function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (sceneDepthTexture && canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    sceneDepthTexture?.destroy();
    sceneDepthTexture = device.createTexture({
        size: [w, h],
        format: "depth32float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    strokeBindGroup = device.createBindGroup({
        layout: strokePipeline.getBindGroupLayout(0),
        entries: [
            { binding: 0, resource: { buffer: uniformBuffer } },
            { binding: 1, resource: { buffer: strokeBuffer } },
            { binding: 2, resource: { buffer: orderBuffer } },
            { binding: 3, resource: sceneDepthTexture.createView() },
            { binding: 4, resource: shadowTexture.createView() },
            { binding: 5, resource: brushTexture.createView() },
            { binding: 6, resource: brushSampler }
        ]
    });
}

// ---------------------------------------------------------------------------
// Ordenado de lejos a cerca (counting sort con claves de 16 bits, como en el juego):
// O(n) y sin crear objetos, así que da igual que haya decenas de miles de vértices.
const keys = new Uint16Array(N);
const candidates = new Uint32Array(N);
const counts = new Uint32Array(65536);
const order = new Uint32Array(N);

function sortStrokes(eye, forward) {
    const P = scene.positions;
    const [ex, ey, ez] = eye, [fx, fy, fz] = forward;
    const keyScale = 65535 / FAR;
    let n = 0;
    for (let i = 0; i < N; i++) {
        const z = (P[i * 3] - ex) * fx + (P[i * 3 + 1] - ey) * fy + (P[i * 3 + 2] - ez) * fz;
        if (z < NEAR || z > FAR) continue;
        candidates[n] = i;
        keys[n] = Math.min(65535, z * keyScale);
        n++;
    }
    counts.fill(0);
    for (let i = 0; i < n; i++) counts[keys[i]]++;
    let sum = 0;
    for (let k = 0; k < 65536; k++) {
        const c = counts[k];
        counts[k] = sum;
        sum += c;
    }
    // posición ascendente (cerca primero) -> la escribimos invertida (lejos primero)
    for (let i = 0; i < n; i++) order[n - 1 - counts[keys[i]]++] = candidates[i];
    device.queue.writeBuffer(orderBuffer, 0, order, 0, n);
    return n;
}

// ---------------------------------------------------------------------------
// Cámara orbital: arrastrar para girar, rueda para acercar.
const orbit = { theta: 0.6, phi: 0.35, radius: 27, target: [0, 0, 0] };
let dragging = false;
let lastInput = -Infinity;

canvas.addEventListener("pointerdown", (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointerup", () => { dragging = false; });
canvas.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    orbit.theta -= e.movementX * 0.005;
    orbit.phi = Math.min(1.45, Math.max(-1.45, orbit.phi + e.movementY * 0.005));
    lastInput = performance.now();
});
canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    orbit.radius = Math.min(42, Math.max(PLANET_RADIUS + 2.5, orbit.radius * Math.exp(e.deltaY * 0.001)));
    lastInput = performance.now();
}, { passive: false });

const sizeSlider = document.getElementById("size");

// ---------------------------------------------------------------------------
const uniforms = new Float32Array(64);
const startTime = performance.now();
let lastTime = startTime;

function render(now) {
    resize();
    const time = (now - startTime) / 1000;
    const dt = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;
    if (!dragging && now - lastInput > 2500) orbit.theta += dt * 0.08;

    // ---- cámara
    const { theta, phi, radius, target } = orbit;
    const eye = [
        target[0] + radius * Math.cos(phi) * Math.sin(theta),
        target[1] + radius * Math.sin(phi),
        target[2] + radius * Math.cos(phi) * Math.cos(theta)
    ];
    const w = canvas.width, h = canvas.height;
    const fovY = (50 * Math.PI) / 180;
    const view = lookAt(eye, target, [0, 1, 0]);
    const viewProj = multiply(perspective(fovY, w / h, NEAR, FAR), view);
    const forward = normalize(sub(target, eye));

    // ---- sol que da vueltas al planeta: día y noche
    const a = time * 0.12 + 0.8;
    const lightDir = normalize([Math.cos(a), 0.45, Math.sin(a)]);
    const lightEye = lightDir.map((v) => v * 30);
    const S = PLANET_RADIUS + 2.5; // el shadow map cubre el planeta entero
    const lightViewProj = multiply(ortho(-S, S, -S, S, 1, 60), lookAt(lightEye, [0, 0, 0], [0, 1, 0]));

    // niebla/encogimiento relativos a la distancia al planeta (el limbo se funde con el papel)
    const fogStart = radius - PLANET_RADIUS * 0.6;
    const fogEnd = radius + PLANET_RADIUS * 0.9;

    const visible = sortStrokes(eye, forward);

    uniforms.set(viewProj, 0);
    uniforms.set(view, 16);
    uniforms.set(lightViewProj, 32);
    uniforms.set([...eye, fogStart], 48);
    uniforms.set([...lightDir, fogEnd], 52);
    uniforms.set([w, h, h / 2 / Math.tan(fovY / 2), time, NEAR, FAR, BRUSH_VARIANTS, Number(sizeSlider.value)], 56);
    device.queue.writeBuffer(uniformBuffer, 0, uniforms);
    device.queue.writeBuffer(cameraDepthUniform, 0, viewProj);
    device.queue.writeBuffer(lightDepthUniform, 0, lightViewProj);

    const encoder = device.createCommandEncoder();

    const depthPass = (texture, bindGroup) => {
        const pass = encoder.beginRenderPass({
            colorAttachments: [],
            depthStencilAttachment: {
                view: texture.createView(),
                depthClearValue: 1,
                depthLoadOp: "clear",
                depthStoreOp: "store"
            }
        });
        pass.setPipeline(depthPipeline);
        pass.setBindGroup(0, bindGroup);
        pass.setVertexBuffer(0, positionBuffer);
        pass.setIndexBuffer(indexBuffer, "uint32");
        pass.drawIndexed(scene.indices.length);
        pass.end();
    };
    depthPass(shadowTexture, lightDepthBindGroup);
    depthPass(sceneDepthTexture, cameraDepthBindGroup);

    const pass = encoder.beginRenderPass({
        colorAttachments: [{
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store"
        }]
    });
    pass.setPipeline(paperPipeline);
    pass.setBindGroup(0, paperBindGroup);
    pass.draw(3);
    pass.setPipeline(strokePipeline);
    pass.setBindGroup(0, strokeBindGroup);
    pass.draw(4, visible);
    pass.end();

    device.queue.submit([encoder.finish()]);

    info.textContent = `${N.toLocaleString()} vértices · ${visible.toLocaleString()} pinceladas enviadas · arrastra para girar`;
    requestAnimationFrame(render);
}

requestAnimationFrame(render);
