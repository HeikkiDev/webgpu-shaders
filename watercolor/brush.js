// Atlas procedural de "manchas" de pincel: N variantes en fila, cada una w x h.
//
//   A (alpha) = forma de la pincelada: alargada, borde irregular, cerdas y
//               huecos de pincel seco hacia la cola.
//   R         = cuánto borde hay en ese punto: en el shader oscurece el color
//               ahí, imitando el pigmento que se acumula en el borde de la acuarela.
//
// El color NO está aquí: lo pone cada vértice.

import { makeRng } from "./math.js";

const smoothstep = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

// Ruido 1D periódico a partir de una tabla de valores aleatorios.
function noise1(rng, size) {
    const table = Array.from({ length: size }, rng);
    return (x) => {
        const i = Math.floor(x);
        const f = x - i;
        const a = table[((i % size) + size) % size];
        const b = table[(((i + 1) % size) + size) % size];
        return a + (b - a) * f * f * (3 - 2 * f);
    };
}

// Ruido 2D de valor (para los huecos del pincel seco).
function noise2(rng, size = 32) {
    const table = Array.from({ length: size * size }, rng);
    const at = (x, y) => table[(((y % size) + size) % size) * size + (((x % size) + size) % size)];
    return (x, y) => {
        const xi = Math.floor(x), yi = Math.floor(y);
        const xf = x - xi, yf = y - yi;
        const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
        const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * u;
        const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * u;
        return a + (b - a) * v;
    };
}

function makeLevel0(variants, w, h, seed) {
    const width = w * variants;
    const data = new Uint8Array(width * h * 4);
    const rng = makeRng(seed);

    for (let v = 0; v < variants; v++) {
        const edge = noise1(rng, 24);       // contorno irregular
        const bristles = noise1(rng, 48);   // rayas de las cerdas
        const dry = noise2(rng);            // huecos de pincel seco
        const taper = 0.2 + rng() * 0.35;   // la cola es más estrecha
        const dryAmount = 0.3 + rng() * 0.45;
        const bristleFreq = 10 + rng() * 14;
        const roundness = 1.8 + rng() * 1.0;
        const flip = rng() < 0.5 ? -1 : 1;  // en qué extremo está la cola

        for (let y = 0; y < h; y++) {
            const vy = ((y + 0.5) / h) * 2 - 1;
            const br = 0.6 + 0.4 * bristles(vy * bristleFreq + v * 11);
            for (let x = 0; x < w; x++) {
                const ux = (((x + 0.5) / w) * 2 - 1) * flip;
                const halfWidth = 1 - taper * smoothstep(-0.3, 1, ux);
                const angle = Math.atan2(vy, ux);
                const ragged = 0.82 + 0.18 * edge((angle / Math.PI) * 6 + v * 3.7);

                const d = (Math.abs(ux) ** roundness + Math.abs(vy / halfWidth) ** 2.2) / ragged;
                let a = 1 - smoothstep(0.62, 1.0, d);

                const tail = smoothstep(0.0, 1.0, ux) * dryAmount;
                a *= 1 - tail * (1 - smoothstep(0.35, 0.65, dry(ux * 3 + v * 7, vy * 12)));
                a *= br;

                const rim = smoothstep(0.35, 0.9, d);

                const o = (y * width + v * w + x) * 4;
                data[o] = Math.round(rim * 255);
                data[o + 1] = 0;
                data[o + 2] = 0;
                data[o + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255);
            }
        }
    }
    return { data, width, height: h };
}

// Reducción 2x2 para los mipmaps: las manchas lejanas son pequeñas y sin
// mipmaps el muestreo "parpadearía".
function downsample({ data, width, height }) {
    const w = Math.max(1, width >> 1), h = Math.max(1, height >> 1);
    const out = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            for (let c = 0; c < 4; c++) {
                let s = 0;
                for (let dy = 0; dy < 2; dy++) {
                    for (let dx = 0; dx < 2; dx++) {
                        const sx = Math.min(width - 1, x * 2 + dx);
                        const sy = Math.min(height - 1, y * 2 + dy);
                        s += data[(sy * width + sx) * 4 + c];
                    }
                }
                out[(y * w + x) * 4 + c] = s >> 2;
            }
        }
    }
    return { data: out, width: w, height: h };
}

/** Crea la textura del atlas (con mipmaps) en el device. */
export function createBrushTexture(device, variants = 8, w = 64, h = 32, seed = 2026) {
    const levels = [makeLevel0(variants, w, h, seed)];
    while (levels.length < 4) levels.push(downsample(levels[levels.length - 1]));

    const texture = device.createTexture({
        size: [levels[0].width, levels[0].height],
        format: "rgba8unorm",
        mipLevelCount: levels.length,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
    });
    levels.forEach((lvl, i) => {
        device.queue.writeTexture(
            { texture, mipLevel: i },
            lvl.data,
            { bytesPerRow: lvl.width * 4 },
            [lvl.width, lvl.height]
        );
    });
    return texture;
}
