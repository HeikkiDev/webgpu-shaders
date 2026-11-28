// Geometría de la escena. Cada malla tiene:
//   positions, normals, colors  -> lo que se pinta (una pincelada por vértice)
//   indices                     -> triángulos que NUNCA se ven: solo sirven
//                                  para la oclusión y las sombras
//   size                        -> tamaño de la pincelada en unidades del mundo
//
// La densidad de vértices ES la resolución del cuadro: más vértices = más
// pinceladas pequeñas; menos vértices = manchas grandes y más "sueltas".

import { makeRng, normalize, cross, dot } from "./math.js";

const rng = makeRng(26);

export const PLANET_RADIUS = 8;
const SEA = -0.05;      // por debajo, el terreno se aplana: agua
const SNOW = 0.36;      // por encima, nieve

// Relieve del planeta en función de la dirección (vector unitario).
function terrain([x, y, z]) {
    return 0.45 * Math.sin(3.1 * x + 1.3) * Math.sin(2.7 * y + 0.4) * Math.sin(3.3 * z + 2.1)
        + 0.22 * Math.sin(7.3 * x + 5.1 * z + 0.7) * Math.cos(6.1 * y)
        + 0.1 * Math.sin(13.0 * y + 11.0 * x) * Math.sin(9.0 * z);
}
const surfaceHeight = (d) => Math.max(terrain(d), SEA);

const PALETTE = {
    water: [[0.18, 0.4, 0.6], [0.36, 0.6, 0.72]],
    sand: [[0.86, 0.76, 0.52], [0.93, 0.85, 0.64]],
    land: [[0.42, 0.6, 0.3], [0.8, 0.74, 0.46]],
    rock: [[0.5, 0.45, 0.42], [0.66, 0.6, 0.54]],
    snow: [[0.93, 0.92, 0.9], [0.78, 0.82, 0.94]]
};

// Color de un vértice: mezcla de dos tonos con una variación suave en el
// espacio + algo de ruido, para que no quede plano.
function paint(p, [c1, c2]) {
    const wave = 0.5 + 0.5 * Math.sin(p[0] * 1.9 + p[1] * 2.3 - p[2] * 1.7);
    const t = Math.min(1, Math.max(0, wave * 0.65 + rng() * 0.35));
    const v = 0.9 + rng() * 0.2;
    return [0, 1, 2].map((i) => (c1[i] + (c2[i] - c1[i]) * t) * v);
}

// verts: [{ p, nrm, colors? }] — `colors` por vértice tiene prioridad sobre el de la malla
function makeMesh(verts, indices, colors, size) {
    const n = verts.length;
    const positions = new Float32Array(n * 3);
    const normals = new Float32Array(n * 3);
    const cols = new Float32Array(n * 3);
    verts.forEach(({ p, nrm, colors: own }, i) => {
        positions.set(p, i * 3);
        normals.set(normalize(nrm), i * 3);
        cols.set(paint(p, own ?? colors), i * 3);
    });
    return { positions, normals, colors: cols, indices: new Uint32Array(indices), size };
}

function icoPoints(level) {
    const t = (1 + Math.sqrt(5)) / 2;
    const pts = [
        [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
        [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
        [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
    ].map(normalize);
    let faces = [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
        [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
        [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
    ];
    for (let l = 0; l < level; l++) {
        const cache = new Map();
        const mid = (a, b) => {
            const key = a < b ? a * 1e6 + b : b * 1e6 + a;
            let m = cache.get(key);
            if (m === undefined) {
                const p = pts[a], q = pts[b];
                pts.push(normalize([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]));
                m = pts.length - 1;
                cache.set(key, m);
            }
            return m;
        };
        faces = faces.flatMap(([a, b, c]) => {
            const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
            return [[a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]];
        });
    }
    return { pts, faces };
}

export function icosphere(level, radius, center, colors, size) {
    const { pts, faces } = icoPoints(level);
    const verts = pts.map((n) => ({
        p: [center[0] + n[0] * radius, center[1] + n[1] * radius, center[2] + n[2] * radius],
        nrm: n
    }));
    return makeMesh(verts, faces.flat(), colors, size);
}

/** El planeta: icosfera desplazada por el relieve, coloreada por altura. */
export function planet(level) {
    const { pts, faces } = icoPoints(level);
    const R = PLANET_RADIUS;
    const heights = pts.map(terrain);
    const pos = pts.map((d, i) => {
        const r = R + Math.max(heights[i], SEA);
        return [d[0] * r, d[1] * r, d[2] * r];
    });

    // normales: suma de las normales de las caras que tocan cada vértice
    const nrm = pts.map(() => [0, 0, 0]);
    for (const [a, b, c] of faces) {
        const pa = pos[a], pb = pos[b], pc = pos[c];
        const fn = cross(
            [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]],
            [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]
        );
        for (const i of [a, b, c]) {
            nrm[i][0] += fn[0]; nrm[i][1] += fn[1]; nrm[i][2] += fn[2];
        }
    }

    const verts = pts.map((d, i) => {
        const h = heights[i];
        let n = nrm[i];
        if (dot(n, d) < 0) n = [-n[0], -n[1], -n[2]];
        const steep = 1 - dot(normalize(n), d);
        let colors = PALETTE.land;
        if (h < SEA) colors = PALETTE.water;
        else if (h < SEA + 0.05) colors = PALETTE.sand;
        else if (h > SNOW + (rng() - 0.5) * 0.12) colors = PALETTE.snow;
        else if (steep > 0.06) colors = PALETTE.rock;
        return { p: pos[i], nrm: n, colors };
    });

    const spacing = Math.sqrt((4 * Math.PI * R * R) / pts.length);
    return makeMesh(verts, faces.flat(), PALETTE.land, spacing * 2.4);
}

export function torus(R, r, segU, segV, center, tilt, colors, size) {
    const c = Math.cos(tilt), s = Math.sin(tilt);
    const rotX = ([x, y, z]) => [x, y * c - z * s, y * s + z * c];
    const verts = [];
    for (let i = 0; i < segU; i++) {
        const u = (i / segU) * Math.PI * 2;
        for (let j = 0; j < segV; j++) {
            const v = (j / segV) * Math.PI * 2;
            const nrm = rotX([Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)]);
            const p = rotX([(R + r * Math.cos(v)) * Math.cos(u), r * Math.sin(v), (R + r * Math.cos(v)) * Math.sin(u)]);
            verts.push({ p: [p[0] + center[0], p[1] + center[1], p[2] + center[2]], nrm });
        }
    }
    const idx = [];
    for (let i = 0; i < segU; i++) {
        for (let j = 0; j < segV; j++) {
            const a = i * segV + j, b = ((i + 1) % segU) * segV + j;
            const c2 = ((i + 1) % segU) * segV + (j + 1) % segV, d = i * segV + (j + 1) % segV;
            idx.push(a, b, c2, a, c2, d);
        }
    }
    return makeMesh(verts, idx, colors, size);
}

// Superficie de revolución a partir de un perfil [[radio, altura], ...].
function lathe(profile, segs, center, colors, size) {
    // densificamos el perfil para tener anillos cada ~0.09 unidades
    const pts = [];
    for (let i = 0; i < profile.length - 1; i++) {
        const [r0, y0] = profile[i], [r1, y1] = profile[i + 1];
        const steps = Math.max(1, Math.round(Math.hypot(r1 - r0, y1 - y0) / 0.09));
        for (let k = 0; k < steps; k++) pts.push([r0 + (r1 - r0) * (k / steps), y0 + (y1 - y0) * (k / steps)]);
    }
    pts.push(profile[profile.length - 1]);

    const verts = [];
    pts.forEach(([r, y], i) => {
        const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
        const dr = next[0] - prev[0], dy = next[1] - prev[1];
        for (let j = 0; j < segs; j++) {
            const a = (j / segs) * Math.PI * 2 + i * 0.37; // giro por anillo: menos "rejilla"
            const ca = Math.cos(a), sa = Math.sin(a);
            verts.push({
                p: [center[0] + r * ca, center[1] + y, center[2] + r * sa],
                nrm: [dy * ca, -dr, dy * sa]
            });
        }
    });
    const idx = [];
    for (let i = 0; i < pts.length - 1; i++) {
        for (let j = 0; j < segs; j++) {
            const a = i * segs + j, b = i * segs + (j + 1) % segs;
            const c = (i + 1) * segs + (j + 1) % segs, d = (i + 1) * segs + j;
            idx.push(a, b, c, a, c, d);
        }
    }
    return makeMesh(verts, idx, colors, size);
}

/** Un abeto en espacio local: base en el origen, creciendo hacia +Y. */
export function tree(height) {
    const w = height * 0.42;
    const crown = lathe(
        [
            [0, height * 0.18], [w, height * 0.18],
            [w * 0.45, height * 0.45], [w * 0.8, height * 0.45],
            [w * 0.3, height * 0.72], [w * 0.55, height * 0.72],
            [0, height]
        ],
        Math.max(12, Math.round((Math.PI * 2 * w) / 0.1)),
        [0, 0, 0],
        [[0.13, 0.36, 0.22], [0.42, 0.58, 0.25]],
        0.2
    );
    const trunk = lathe(
        [[0, -0.15], [0.12, -0.15], [0.1, height * 0.2], [0, height * 0.2]],
        10,
        [0, 0, 0],
        [[0.36, 0.22, 0.14], [0.5, 0.33, 0.2]],
        0.14
    );
    return [crown, trunk];
}

/**
 * Lleva una malla de espacio local (Y = arriba) a la superficie del planeta:
 * su "arriba" pasa a ser `up` (la vertical del planeta en ese punto), con un
 * giro `yaw` alrededor de esa vertical.
 */
function placeMesh(mesh, base, up, yaw) {
    const ref = Math.abs(up[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
    const t0 = normalize(cross(ref, up));
    const b0 = cross(up, t0);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const t = [0, 1, 2].map((i) => t0[i] * c + b0[i] * s);
    const b = [0, 1, 2].map((i) => b0[i] * c - t0[i] * s);
    const apply = (arr, offset) => {
        for (let i = 0; i < arr.length; i += 3) {
            const x = arr[i], y = arr[i + 1], z = arr[i + 2];
            for (let k = 0; k < 3; k++) arr[i + k] = x * t[k] + y * up[k] + z * b[k] + offset[k];
        }
    };
    apply(mesh.positions, base);
    apply(mesh.normals, [0, 0, 0]);
}

function randomDirection() {
    for (;;) {
        const v = [rng() * 2 - 1, rng() * 2 - 1, rng() * 2 - 1];
        const l = Math.hypot(...v);
        if (l > 0.1 && l <= 1) return v.map((x) => x / l);
    }
}

/** Junta todas las mallas en unos únicos buffers. */
export function merge(meshes) {
    const count = meshes.reduce((s, m) => s + m.positions.length / 3, 0);
    const icount = meshes.reduce((s, m) => s + m.indices.length, 0);
    const out = {
        count,
        positions: new Float32Array(count * 3),
        normals: new Float32Array(count * 3),
        colors: new Float32Array(count * 3),
        sizes: new Float32Array(count),
        seeds: new Float32Array(count),
        indices: new Uint32Array(icount)
    };
    let v = 0, k = 0;
    for (const m of meshes) {
        const n = m.positions.length / 3;
        out.positions.set(m.positions, v * 3);
        out.normals.set(m.normals, v * 3);
        out.colors.set(m.colors, v * 3);
        out.sizes.fill(m.size, v, v + n);
        for (let i = 0; i < m.indices.length; i++) out.indices[k + i] = m.indices[i] + v;
        v += n;
        k += m.indices.length;
    }
    for (let i = 0; i < count; i++) out.seeds[i] = rng() * 1000;
    return out;
}

export function buildScene() {
    const meshes = [planet(6)];
    const used = [];

    // Un punto de tierra firme (ni agua ni nieve), separado de lo ya colocado.
    const spot = (minAngle) => {
        for (let tries = 0; tries < 5000; tries++) {
            const d = randomDirection();
            const h = terrain(d);
            if (h < SEA + 0.07 || h > SNOW - 0.04) continue;
            if (used.some((u) => dot(u, d) > Math.cos(minAngle))) continue;
            used.push(d);
            return d;
        }
        return null;
    };
    const place = (parts, minAngle) => {
        const d = spot(minAngle);
        if (!d) return;
        const r = PLANET_RADIUS + surfaceHeight(d);
        const base = d.map((x) => x * r);
        const yaw = rng() * Math.PI * 2;
        parts.forEach((m) => placeMesh(m, base, d, yaw));
        meshes.push(...parts);
    };

    place([icosphere(4, 1.2, [0, 1.1, 0], [[0.78, 0.18, 0.16], [0.95, 0.5, 0.26]], 0.24)], 0.3);
    place([torus(0.9, 0.34, 64, 24, [0, 1.0, 0], 1.1, [[0.12, 0.42, 0.55], [0.35, 0.68, 0.7]], 0.22)], 0.3);
    place([icosphere(3, 0.55, [0, 0.5, 0], [[0.93, 0.9, 0.86], [0.78, 0.82, 0.94]], 0.2)], 0.2);
    for (let i = 0; i < 40; i++) place(tree(1.4 + rng() * 1.4), 0.12);

    return merge(meshes);
}
