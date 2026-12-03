#!/usr/bin/env python3
"""Build the hidden AR test assets for Pocket #341.

Reads the day sprite out of public/atlas/plant-day.png (the cell recorded in
public/atlas/manifest.json) and writes:

  public/ar/pocket-341.glb    preview, Scene Viewer, WebXR
  public/ar/pocket-341.usdz   iPhone AR Quick Look
  public/ar/pocket-341.png    poster / no-WebGL fallback

The model is a cardboard cutout: a double-sided textured card with a thin
rim, split into pot, foliage and watering can so the leaves can sit a few
millimetres forward and sway. Real-world height is 20 cm.

Requires Pillow (pip install pillow). Re-run from the repo root:

  python3 scripts/build-ar-pocket.py
"""
import io, json, math, os, struct, zlib
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ATLAS = os.path.join(ROOT, 'public', 'atlas', 'plant-day.png')
MANIFEST = os.path.join(ROOT, 'public', 'atlas', 'manifest.json')
OUT = os.path.join(ROOT, 'public', 'ar')
POCKET = 341
HEIGHT_M = 0.20          # tabletop plant, pinch-to-resize in Quick Look
THICK = 0.006            # card thickness in metres
UPSCALE = 8              # nearest-neighbour, so linear filtering still looks pixelated
FOLIAGE_Z = 0.008        # leaves sit in front of the pot
CAN_Z = 0.014            # watering can sits a little further forward
SHADOW_Y = 0.0012
# 4 cycles of a 3s sway. Time codes are frames at 24 fps (USD) and seconds (glTF).
FPS = 24
PERIOD_S = 3.0
CYCLES = 4
SWAY_DEG = 2.1
BOB_M = 0.0035

def main():
    sprite, cell = load_sprite()
    w, h = sprite.size
    pix = HEIGHT_M / h
    opaque = [[sprite.getpixel((x, y))[3] >= 128 for x in range(w)] for y in range(h)]
    foliage, pot, can = split_layers(opaque)
    print(f'sprite {w}x{h} from cell {cell}  pixel={pix*1000:.2f}mm  foliage={len(foliage)} pot={len(pot)} can={len(can)}')
    tex = bake_texture(sprite, opaque)
    shadow_png = bake_shadow()
    pivot = foliage_pivot(foliage, w, h, pix)
    print(f'pivot ({pivot[0]:.4f}, {pivot[1]:.4f}) m')

    stand_card, stand_edge = Mesh(), Mesh()
    add_card(stand_card, stand_edge, pot, 0.0, (0.0, 0.0), opaque, w, h, pix)
    add_card(stand_card, stand_edge, can, CAN_Z, (0.0, 0.0), opaque, w, h, pix)
    fol_card, fol_edge = Mesh(), Mesh()
    add_card(fol_card, fol_edge, foliage, 0.0, pivot, opaque, w, h, pix)
    shadow = shadow_mesh(opaque, w, h, pix)

    def world_bounds(mesh, origin):
        xs, ys, zs = [], [], []
        for x, y, z in mesh.pos:
            xs.append(x + origin[0]); ys.append(y + origin[1]); zs.append(z + origin[2])
        return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))
    print('stand', world_bounds(stand_card, (0, 0, 0)))
    print('foliage', world_bounds(fol_card, (pivot[0], pivot[1], FOLIAGE_Z)))
    print('tris', 'stand', stand_card.tris + stand_edge.tris, 'foliage', fol_card.tris + fol_edge.tris, 'shadow', shadow.tris)

    os.makedirs(OUT, exist_ok=True)
    poster = bake_poster(tex)
    poster_path = os.path.join(OUT, 'pocket-341.png')
    poster.save(poster_path, 'PNG')

    glb = build_glb(stand_card, stand_edge, fol_card, fol_edge, shadow, pivot, tex, shadow_png)
    usdz = build_usdz(stand_card, stand_edge, fol_card, fol_edge, shadow, pivot, tex, shadow_png)
    glb_path = os.path.join(OUT, 'pocket-341.glb')
    usdz_path = os.path.join(OUT, 'pocket-341.usdz')
    open(glb_path, 'wb').write(glb)
    open(usdz_path, 'wb').write(usdz)
    check_glb(glb)
    check_usdz(usdz)
    print('wrote', os.path.relpath(glb_path, ROOT), len(glb), 'bytes')
    print('wrote', os.path.relpath(usdz_path, ROOT), len(usdz), 'bytes')
    print('wrote', os.path.relpath(poster_path, ROOT), os.path.getsize(poster_path), 'bytes')

def load_sprite():
    man = json.load(open(MANIFEST))
    cell = man['segments']['plant']['cells'][str(POCKET)]
    x, y, cw, ch = cell[0], cell[1], cell[2], cell[3]
    im = Image.open(ATLAS).convert('RGBA')
    crop = im.crop((x, y, x + cw, y + ch))
    box = crop.getbbox()
    if not box:
        raise SystemExit('Pocket sprite is empty')
    return crop.crop(box), cell

def split_layers(opaque):
    """Pot, foliage and the separate watering-can component."""
    h, w = len(opaque), len(opaque[0])
    seen = [[False] * w for _ in range(h)]
    comps = []
    for y in range(h):
        for x in range(w):
            if seen[y][x] or not opaque[y][x]:
                continue
            stack = [(x, y)]
            seen[y][x] = True
            pts = []
            while stack:
                cx, cy = stack.pop()
                pts.append((cx, cy))
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = cx + dx, cy + dy
                    if 0 <= nx < w and 0 <= ny < h and not seen[ny][nx] and opaque[ny][nx]:
                        seen[ny][nx] = True
                        stack.append((nx, ny))
            comps.append(pts)
    comps.sort(key=len, reverse=True)
    if len(comps) < 2:
        raise SystemExit('expected the plant and the watering can as two pieces')
    plant, can = comps[0], comps[1]
    # Row 14 is the orange pot rim (see the atlas crop). Leaves and stem are above it.
    foliage = {(x, y) for x, y in plant if y <= 13}
    pot = {(x, y) for x, y in plant if y >= 14}
    if not foliage or not pot:
        raise SystemExit('layer split failed')
    return foliage, pot, set(can)

def foliage_pivot(foliage, w, h, pix):
    stem = [x for x, y in foliage if 9 <= y <= 11]
    ix = (sum(stem) / len(stem) + 0.5) if stem else (w / 2)
    iy = 14.0  # image y where the stem meets the pot
    return ((ix - w / 2) * pix, (h - iy) * pix)

def bake_texture(sprite, opaque):
    """Bleed edge colour into transparent pixels, then nearest-neighbour upscale."""
    w, h = sprite.size
    img = sprite.copy()
    px = img.load()
    for _ in range(2):
        src = img.copy().load()
        for y in range(h):
            for x in range(w):
                if opaque[y][x]:
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < w and 0 <= ny < h and src[nx, ny][3] >= 128:
                        r, g, b, _a = src[nx, ny]
                        px[x, y] = (r, g, b, 0)
                        break
    return img.resize((w * UPSCALE, h * UPSCALE), Image.NEAREST)

def bake_shadow():
    size = 256
    im = Image.new('RGBA', (size, size), (255, 255, 255, 0))
    px = im.load()
    cx = cy = (size - 1) / 2
    rx, ry = size * 0.40, size * 0.40
    for y in range(size):
        for x in range(size):
            d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
            if d >= 1:
                a = 0
            else:
                a = int(255 * (1 - d) ** 1.7)
            px[x, y] = (255, 255, 255, a)
    return im

def bake_poster(tex):
    """Crisp plant on a transparent card, with a soft contact shadow. Fallback art."""
    canvas = Image.new('RGBA', (640, 800), (0, 0, 0, 0))
    # ellipse shadow
    sh = Image.new('RGBA', (420, 120), (0, 0, 0, 0))
    sp = sh.load()
    for y in range(sh.height):
        for x in range(sh.width):
            d = ((x - 209) / 180) ** 2 + ((y - 60) / 36) ** 2
            a = int(max(0.0, 90 * math.exp(-d * 2.2)))
            sp[x, y] = (40, 28, 16, a)
    canvas.alpha_composite(sh, (110, 560))
    plant = tex.copy()
    # fit the sprite to ~460px tall
    scale = 460 / plant.height
    plant = plant.resize((max(1, int(plant.width * scale)), 460), Image.NEAREST)
    canvas.alpha_composite(plant, ((640 - plant.width) // 2, 150))
    return canvas

class Mesh:
    def __init__(self):
        self.pos, self.nrm, self.uv, self.idx = [], [], [], []
    @property
    def tris(self):
        return len(self.idx) // 3
    def _vert(self, p, n, uv):
        self.pos.append(p); self.nrm.append(n); self.uv.append(uv)
        return len(self.pos) - 1
    def tri(self, pts, n, uvs):
        ids = [self._vert(pts[i], n, uvs[i]) for i in range(3)]
        self.idx.extend(ids)
    def quad(self, pts, n, uvs):
        self.tri(pts[0:3], n, uvs[0:3])
        self.tri((pts[0], pts[2], pts[3]), n, (uvs[0], uvs[2], uvs[3]))

def add_card(card, edge, pixels, z_center, pivot, opaque, w, h, pix):
    if not pixels:
        return
    xs = [p[0] for p in pixels]; ys = [p[1] for p in pixels]
    x0, x1 = min(xs), max(xs) + 1
    y0, y1 = min(ys), max(ys) + 1
    inset = 0.5 / (w * UPSCALE)
    u0, u1 = x0 / w + inset, x1 / w - inset
    v0, v1 = y0 / h + inset, y1 / h - inset  # glTF v grows downward
    zf, zb = z_center + THICK / 2, z_center - THICK / 2

    def wp(ix, iy, z):
        x = (ix - w / 2) * pix - pivot[0]
        y = (h - iy) * pix - pivot[1]
        return (x, y, z)

    bl, br = wp(x0, y1, zf), wp(x1, y1, zf)
    tr, tl = wp(x1, y0, zf), wp(x0, y0, zf)
    card.quad((bl, br, tr, tl), (0, 0, 1), ((u0, v1), (u1, v1), (u1, v0), (u0, v0)))
    blb, brb = wp(x0, y1, zb), wp(x1, y1, zb)
    trb, tlb = wp(x1, y0, zb), wp(x0, y0, zb)
    # Same UVs as the front, so the back reads like the reverse of a single double-sided plane.
    card.quad((blb, tlb, trb, brb), (0, 0, -1), ((u0, v1), (u0, v0), (u1, v0), (u1, v1)))

    def covered(nx, ny):
        return 0 <= nx < w and 0 <= ny < h and opaque[ny][nx]

    for ix, iy in pixels:
        if not covered(ix - 1, iy):
            side(edge, wp(ix, iy, zf), wp(ix, iy, zb), wp(ix, iy + 1, zb), wp(ix, iy + 1, zf), (-1, 0, 0))
        if not covered(ix + 1, iy):
            side(edge, wp(ix + 1, iy, zf), wp(ix + 1, iy + 1, zf), wp(ix + 1, iy + 1, zb), wp(ix + 1, iy, zb), (1, 0, 0))
        if not covered(ix, iy - 1):
            side(edge, wp(ix, iy, zf), wp(ix + 1, iy, zf), wp(ix + 1, iy, zb), wp(ix, iy, zb), (0, 1, 0))
        if not covered(ix, iy + 1):
            side(edge, wp(ix, iy + 1, zf), wp(ix, iy + 1, zb), wp(ix + 1, iy + 1, zb), wp(ix + 1, iy + 1, zf), (0, -1, 0))

def side(edge, a, b, c, d, normal):
    edge.quad((a, b, c, d), normal, ((0, 0), (1, 0), (1, 1), (0, 1)))
    # First triangle a-b-c should face `normal`.
    ab = (b[0] - a[0], b[1] - a[1], b[2] - a[2])
    ac = (c[0] - a[0], c[1] - a[1], c[2] - a[2])
    cr = (ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0])
    if cr[0] * normal[0] + cr[1] * normal[1] + cr[2] * normal[2] <= 0:
        raise SystemExit(f'side winding disagrees with normal {normal} cross {cr}')

def shadow_mesh(opaque, w, h, pix):
    xs = [x for y in range(h) for x in range(w) if opaque[y][x]]
    minx, maxx = min(xs), max(xs) + 1
    cx = ((minx + maxx) / 2 - w / 2) * pix
    hw = (maxx - minx) * pix * 0.42
    hd = hw * 0.55
    y = SHADOW_Y
    m = Mesh()
    zc = 0.004
    bl = (cx - hw, y, zc + hd)
    br = (cx + hw, y, zc + hd)
    tr = (cx + hw, y, zc - hd)
    tl = (cx - hw, y, zc - hd)
    m.quad((bl, br, tr, tl), (0, 1, 0), ((0, 1), (1, 1), (1, 0), (0, 0)))
    return m

def keys():
    """Sway samples. Frame 0 and the last frame share the rest pose so the loop is seamless."""
    duration_s = PERIOD_S * CYCLES
    frames = list(range(0, int(duration_s * FPS), 3))
    end = int(round(duration_s * FPS))
    if frames[-1] != end:
        frames.append(end)
    out = []
    for f in frames:
        phase = 2 * math.pi * (f / FPS) / PERIOD_S
        s = math.sin(phase)
        out.append((f / FPS, f, s * BOB_M, s * SWAY_DEG))
    return out

def png_bytes(im):
    buf = io.BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return buf.getvalue()

def build_glb(stand_card, stand_edge, fol_card, fol_edge, shadow, pivot, tex, shadow_im):
    samples = keys()
    binbuf = bytearray()
    views, accessors = [], []

    def align(n=4):
        while len(binbuf) % n:
            binbuf.append(0)

    def push_bytes(data, target=None):
        align(4)
        off = len(binbuf)
        binbuf.extend(data)
        view = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target:
            view['target'] = target
        views.append(view)
        return len(views) - 1

    def f32(values):
        return struct.pack('<' + 'f' * len(values), *values)

    def add_mesh_primitives(card, edge, card_material=0):
        prims = []
        for mesh, material in ((card, card_material), (edge, 1)):
            if not mesh.idx:
                continue
            pos = [c for p in mesh.pos for c in p]
            nrm = [c for p in mesh.nrm for c in p]
            uv = [c for p in mesh.uv for c in p]
            idx = mesh.idx
            mv = max(idx)
            if mv > 65535:
                raise SystemExit('index overflow')
            ib = struct.pack('<' + 'H' * len(idx), *idx)
            iv = push_bytes(ib, 34963)
            pv = push_bytes(f32(pos), 34962)
            nv = push_bytes(f32(nrm), 34962)
            uvv = push_bytes(f32(uv), 34962)
            def acc(view, comp, count, mins, maxs, ctype=5126):
                a = {'bufferView': view, 'componentType': ctype, 'count': count, 'type': comp, 'min': mins, 'max': maxs}
                accessors.append(a)
                return len(accessors) - 1
            pmin = [min(pos[i::3]) for i in range(3)]
            pmax = [max(pos[i::3]) for i in range(3)]
            umin = [min(uv[0::2]), min(uv[1::2])]
            umax = [max(uv[0::2]), max(uv[1::2])]
            prim = {
                'attributes': {
                    'POSITION': acc(pv, 'VEC3', len(mesh.pos), pmin, pmax),
                    'NORMAL': acc(nv, 'VEC3', len(mesh.nrm), [-1, -1, -1], [1, 1, 1]),
                    'TEXCOORD_0': acc(uvv, 'VEC2', len(mesh.uv), umin, umax),
                },
                'indices': acc(iv, 'SCALAR', len(idx), [min(idx)], [max(idx)], 5123),
                'material': material,
                'mode': 4,
            }
            prims.append(prim)
        return prims

    stand_prims = add_mesh_primitives(stand_card, stand_edge)
    fol_prims = add_mesh_primitives(fol_card, fol_edge)
    sh_prims = add_mesh_primitives(shadow, Mesh(), 2)

    times = [s[0] for s in samples]
    trans = []
    rots = []
    for _t, _f, bob, deg in samples:
        trans.extend((pivot[0], pivot[1] + bob, FOLIAGE_Z))
        ang = math.radians(deg) / 2
        rots.extend((0.0, 0.0, math.sin(ang), math.cos(ang)))
    tv = push_bytes(f32(times))
    trv = push_bytes(f32(trans))
    rv = push_bytes(f32(rots))
    def acc_anim(view, comp, count, mins, maxs):
        accessors.append({'bufferView': view, 'componentType': 5126, 'count': count, 'type': comp, 'min': mins, 'max': maxs})
        return len(accessors) - 1
    t_acc = acc_anim(tv, 'SCALAR', len(times), [min(times)], [max(times)])
    tr_min = [min(trans[i::3]) for i in range(3)]
    tr_max = [max(trans[i::3]) for i in range(3)]
    tr_acc = acc_anim(trv, 'VEC3', len(times), tr_min, tr_max)
    rt_min = [min(rots[i::4]) for i in range(4)]
    rt_max = [max(rots[i::4]) for i in range(4)]
    rt_acc = acc_anim(rv, 'VEC4', len(times), rt_min, rt_max)

    sprite_png = png_bytes(tex)
    shadow_png = png_bytes(shadow_im)
    sprite_view = push_bytes(sprite_png)
    shadow_view = push_bytes(shadow_png)

    gltf = {
        'asset': {
            'version': '2.0',
            'generator': 'pocket-viewer ar-test',
            'copyright': 'Unofficial fan model of Pocket 341. The sprite belongs to its owner.',
        },
        'extensionsUsed': ['KHR_materials_unlit'],
        'scene': 0,
        'scenes': [{'name': 'Pocket341', 'nodes': [0]}],
        'nodes': [
            {'name': 'Root', 'children': [1, 2, 3]},
            {'name': 'Stand', 'mesh': 0},
            {'name': 'Foliage', 'mesh': 1, 'translation': [pivot[0], pivot[1], FOLIAGE_Z], 'rotation': [0, 0, 0, 1]},
            {'name': 'Shadow', 'mesh': 2},
        ],
        'meshes': [
            {'name': 'Stand', 'primitives': stand_prims},
            {'name': 'Foliage', 'primitives': fol_prims},
            {'name': 'Shadow', 'primitives': sh_prims},
        ],
        'materials': [
            {
                'name': 'Sprite',
                'pbrMetallicRoughness': {
                    'baseColorTexture': {'index': 0},
                    'metallicFactor': 0,
                    'roughnessFactor': 1,
                },
                'alphaMode': 'MASK',
                'alphaCutoff': 0.5,
                'doubleSided': True,
                'extensions': {'KHR_materials_unlit': {}},
            },
            {
                'name': 'Edge',
                'pbrMetallicRoughness': {
                    'baseColorFactor': [0.23, 0.13, 0.06, 1],
                    'metallicFactor': 0,
                    'roughnessFactor': 0.92,
                },
                'doubleSided': False,
            },
            {
                'name': 'Shadow',
                'pbrMetallicRoughness': {
                    'baseColorFactor': [0, 0, 0, 1],
                    'baseColorTexture': {'index': 1},
                    'metallicFactor': 0,
                    'roughnessFactor': 1,
                },
                'alphaMode': 'BLEND',
                'doubleSided': True,
                'extensions': {'KHR_materials_unlit': {}},
            },
        ],
        'textures': [
            {'sampler': 0, 'source': 0},
            {'sampler': 0, 'source': 1},
        ],
        'samplers': [{
            'magFilter': 9728,  # NEAREST
            'minFilter': 9728,
            'wrapS': 33071,     # CLAMP_TO_EDGE
            'wrapT': 33071,
        }],
        'images': [
            {'bufferView': sprite_view, 'mimeType': 'image/png', 'name': 'sprite'},
            {'bufferView': shadow_view, 'mimeType': 'image/png', 'name': 'shadow'},
        ],
        'animations': [{
            'name': 'Idle',
            'channels': [
                {'sampler': 0, 'target': {'node': 2, 'path': 'translation'}},
                {'sampler': 1, 'target': {'node': 2, 'path': 'rotation'}},
            ],
            'samplers': [
                {'input': t_acc, 'interpolation': 'LINEAR', 'output': tr_acc},
                {'input': t_acc, 'interpolation': 'LINEAR', 'output': rt_acc},
            ],
        }],
        'buffers': [{'byteLength': len(binbuf)}],
        'bufferViews': views,
        'accessors': accessors,
    }
    # buffer byteLength must match the BIN chunk. Pad the bin to 4 bytes first.
    while len(binbuf) % 4:
        binbuf.append(0)
    gltf['buffers'][0]['byteLength'] = len(binbuf)
    js = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    while len(js) % 4:
        js += b' '
    def chunk(tag, data):
        return struct.pack('<II', len(data), tag) + data
    body = chunk(0x4E4F534A, js) + chunk(0x004E4942, bytes(binbuf))
    return struct.pack('<III', 0x46546C67, 2, 12 + len(body)) + body

def usd_vec(values, width):
    parts = []
    for i in range(0, len(values), width):
        parts.append('(' + ', '.join(f'{v:.6f}' for v in values[i:i + width]) + ')')
    return '[' + ', '.join(parts) + ']'

def usd_ints(values):
    return '[' + ', '.join(str(v) for v in values) + ']'

def mesh_block(name, material, mesh, textured):
    pos = [c for p in mesh.pos for c in p]
    nrm = [c for p in mesh.nrm for c in p]
    idx = mesh.idx
    counts = [3] * (len(idx) // 3)
    uv_line = ''
    if textured:
        uv = [c for p in mesh.uv for c in p]
        uv_line = f"""
        texCoord2f[] primvars:st = {usd_vec(uv, 2)} (
            interpolation = "vertex"
        )"""
    return f"""
        def Mesh "{name}" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        )
        {{
            rel material:binding = </Materials/{material}>
            uniform bool doubleSided = 1
            uniform token subdivisionScheme = "none"
            int[] faceVertexCounts = {usd_ints(counts)}
            int[] faceVertexIndices = {usd_ints(idx)}
            point3f[] points = {usd_vec(pos, 3)}
            normal3f[] normals = {usd_vec(nrm, 3)} (
                interpolation = "vertex"
            ){uv_line}
        }}"""

def xform_block(name, translate, meshes_usda, samples=None):
    if samples is None:
        x, y, z = translate
        ops = f"""
            double3 xformOp:translate = ({x:.6f}, {y:.6f}, {z:.6f})
            uniform token[] xformOpOrder = ["xformOp:translate"]"""
    else:
        t_lines = []
        r_lines = []
        for _sec, frame, bob, deg in samples:
            x, y, z = translate
            t_lines.append(f'                {frame}: ({x:.6f}, {y + bob:.6f}, {z:.6f}),')
            r_lines.append(f'                {frame}: {deg:.6f},')
        ops = f"""
            double3 xformOp:translate.timeSamples = {{
{chr(10).join(t_lines)}
            }}
            float xformOp:rotateZ.timeSamples = {{
{chr(10).join(r_lines)}
            }}
            uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateZ"]"""
    return f"""
        def Xform "{name}" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        )
        {{
            rel material:binding = </Materials/Sprite>{ops}
{meshes_usda}
        }}"""

def material_sprite():
    return """
    def Material "Sprite"
    {
        token outputs:surface.connect = </Materials/Sprite/PreviewSurface.outputs:surface>
        def Shader "PreviewSurface"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor.connect = </Materials/Sprite/Tex.outputs:rgb>
            float inputs:opacity.connect = </Materials/Sprite/Tex.outputs:a>
            float inputs:opacityThreshold = 0.5
            float inputs:roughness = 1
            float inputs:metallic = 0
            int inputs:useSpecularWorkflow = 0
            token outputs:surface
        }
        def Shader "UV"
        {
            uniform token info:id = "UsdPrimvarReader_float2"
            token inputs:varname = "st"
            float2 inputs:fallback = (0, 0)
            float2 outputs:result
        }
        def Shader "Tex"
        {
            uniform token info:id = "UsdUVTexture"
            asset inputs:file = @textures/sprite.png@
            float2 inputs:st.connect = </Materials/Sprite/UV.outputs:result>
            token inputs:sourceColorSpace = "sRGB"
            token inputs:wrapS = "clamp"
            token inputs:wrapT = "clamp"
            float outputs:r
            float outputs:g
            float outputs:b
            float3 outputs:rgb
            float outputs:a
        }
    }"""

def material_edge():
    return """
    def Material "Edge"
    {
        token outputs:surface.connect = </Materials/Edge/PreviewSurface.outputs:surface>
        def Shader "PreviewSurface"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor = (0.23, 0.13, 0.06)
            float inputs:roughness = 0.92
            float inputs:metallic = 0
            float inputs:opacity = 1
            int inputs:useSpecularWorkflow = 0
            token outputs:surface
        }
    }"""

def material_shadow():
    # opacityThreshold keeps Quick Look from painting a solid rectangle if it
    # cannot blend. The cutoff leaves a small dark oval, not the whole quad.
    return """
    def Material "Shadow"
    {
        token outputs:surface.connect = </Materials/Shadow/PreviewSurface.outputs:surface>
        def Shader "PreviewSurface"
        {
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor = (0.06, 0.045, 0.03)
            float inputs:opacity.connect = </Materials/Shadow/ShadowTex.outputs:a>
            float inputs:opacityThreshold = 0.35
            float inputs:roughness = 1
            float inputs:metallic = 0
            int inputs:useSpecularWorkflow = 0
            token outputs:surface
        }
        def Shader "UV"
        {
            uniform token info:id = "UsdPrimvarReader_float2"
            token inputs:varname = "st"
            float2 inputs:fallback = (0, 0)
            float2 outputs:result
        }
        def Shader "ShadowTex"
        {
            uniform token info:id = "UsdUVTexture"
            asset inputs:file = @textures/shadow.png@
            float2 inputs:st.connect = </Materials/Shadow/UV.outputs:result>
            token inputs:sourceColorSpace = "raw"
            token inputs:wrapS = "clamp"
            token inputs:wrapT = "clamp"
            float outputs:r
            float outputs:g
            float outputs:b
            float3 outputs:rgb
            float outputs:a
        }
    }"""

def build_usdz(stand_card, stand_edge, fol_card, fol_edge, shadow, pivot, tex, shadow_im):
    samples = keys()
    end_frame = samples[-1][1]
    stand = mesh_block('Card', 'Sprite', stand_card, True) + mesh_block('Edge', 'Edge', stand_edge, False)
    fol = mesh_block('Card', 'Sprite', fol_card, True) + mesh_block('Edge', 'Edge', fol_edge, False)
    sh = mesh_block('Card', 'Shadow', shadow, True)
    body = ''
    body += xform_block('Stand', (0, 0, 0), stand)
    body += xform_block('Foliage', (pivot[0], pivot[1], FOLIAGE_Z), fol, samples)
    body += xform_block('Shadow', (0, 0, 0), sh)
    usda = f"""#usda 1.0
(
    defaultPrim = "Root"
    metersPerUnit = 1
    upAxis = "Y"
    startTimeCode = 0
    endTimeCode = {end_frame}
    timeCodesPerSecond = {FPS}
    customLayerData = {{
        string creator = "pocket-viewer ar-test"
        string pocket = "341"
    }}
)

def Xform "Root" (
    kind = "component"
    prepend apiSchemas = ["Preliminary_AnchoringAPI"]
)
{{
    uniform token preliminary:anchoring:type = "plane"
    uniform token preliminary:planeAnchoring:alignment = "horizontal"
{body}
}}

def "Materials"
{{
{material_sprite()}
{material_edge()}
{material_shadow()}
}}
"""
    files = [
        ('model.usda', usda.encode('utf-8')),
        ('textures/sprite.png', png_bytes(tex)),
        ('textures/shadow.png', png_bytes(shadow_im)),
    ]
    return pack_usdz(files)

def pack_usdz(files):
    """Uncompressed ZIP with each file's data 64-byte aligned (USDZ spec)."""
    local_parts = []
    central_parts = []
    offset = 0
    for name, data in files:
        name_b = name.encode('utf-8')
        base = offset + 30 + len(name_b)
        mis = base % 64
        if mis == 0:
            extra = b''
        else:
            need = (64 - mis) % 64
            if need < 4:
                need += 64
            extra = struct.pack('<HH', 12345, need - 4) + (b'\x00' * (need - 4))
        data_off = offset + 30 + len(name_b) + len(extra)
        if data_off % 64 != 0:
            raise SystemExit(f'alignment failed for {name}: {data_off}')
        crc = zlib.crc32(data) & 0xFFFFFFFF
        local = struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, 0, 0, 0, crc, len(data), len(data), len(name_b), len(extra))
        local_parts.append(local + name_b + extra + data)
        central = struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0, 0, 0, 0, crc, len(data), len(data), len(name_b), len(extra), 0, 0, 0, 0, offset)
        central_parts.append(central + name_b + extra)
        offset += len(local_parts[-1])
    central_blob = b''.join(central_parts)
    end = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(files), len(files), len(central_blob), offset, 0)
    return b''.join(local_parts) + central_blob + end

def check_glb(blob):
    magic, version, length = struct.unpack_from('<III', blob, 0)
    if magic != 0x46546C67 or version != 2 or length != len(blob):
        raise SystemExit(f'bad glb header {magic:#x} {version} {length} vs {len(blob)}')
    off = 12
    js = None
    for _ in range(2):
        clen, ctype = struct.unpack_from('<II', blob, off)
        chunk = blob[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode('utf-8').rstrip())
        off += 8 + clen
    if not js:
        raise SystemExit('glb json missing')
    assert js['asset']['version'] == '2.0'
    assert js['animations'][0]['name'] == 'Idle'
    assert len(js['images']) == 2
    assert js['materials'][0]['alphaMode'] == 'MASK'
    assert js['materials'][0]['doubleSided'] is True
    shadow_prims = js['meshes'][2]['primitives']
    assert len(shadow_prims) == 1 and shadow_prims[0]['material'] == 2, shadow_prims
    assert js['materials'][2]['alphaMode'] == 'BLEND'
    # buffer views sit inside the bin
    blen = js['buffers'][0]['byteLength']
    for v in js['bufferViews']:
        assert v['byteOffset'] + v['byteLength'] <= blen
    print('glb ok', 'meshes', len(js['meshes']), 'accessors', len(js['accessors']), 'bin', blen)

def check_usdz(blob):
    import zipfile
    z = zipfile.ZipFile(io.BytesIO(blob))
    names = z.namelist()
    if names[0] != 'model.usda':
        raise SystemExit(f'first usdz entry must be the usd, got {names[0]}')
    for info in z.infolist():
        if info.compress_type != zipfile.ZIP_STORED:
            raise SystemExit(f'{info.filename} is compressed')
    # 64-byte alignment of local file data
    off = 0
    need = {'model.usda': False, 'textures/sprite.png': False, 'textures/shadow.png': False}
    while off + 4 <= len(blob) and blob[off:off + 4] == b'PK\x03\x04':
        _sig, _ver, _flag, method, _t, _d, _crc, csize, usize, nlen, elen = struct.unpack_from('<IHHHHHIIIHH', blob, off)
        name = blob[off + 30:off + 30 + nlen].decode()
        data_off = off + 30 + nlen + elen
        if data_off % 64 != 0:
            raise SystemExit(f'{name} data at {data_off} is not 64-byte aligned')
        if method != 0 or csize != usize:
            raise SystemExit(f'{name} not stored')
        need[name] = True
        off = data_off + csize
    if not all(need.values()):
        raise SystemExit(f'missing usdz entries {need}')
    usda = z.read('model.usda').decode('utf-8')
    for needle in (
        'metersPerUnit = 1', 'upAxis = "Y"', 'defaultPrim = "Root"',
        'Preliminary_AnchoringAPI', 'preliminary:anchoring:type = "plane"',
        'preliminary:planeAnchoring:alignment = "horizontal"',
        'doubleSided = 1', 'opacityThreshold = 0.5',
        '@textures/sprite.png@', '@textures/shadow.png@',
        'xformOp:rotateZ.timeSamples', 'def Mesh "Card"', 'def Mesh "Edge"',
    ):
        if needle not in usda:
            raise SystemExit(f'usda missing {needle}')
    # textures are real PNGs
    for tex in ('textures/sprite.png', 'textures/shadow.png'):
        raw = z.read(tex)
        im = Image.open(io.BytesIO(raw))
        im.load()
        if im.format != 'PNG' or im.mode != 'RGBA':
            raise SystemExit(f'{tex} is {im.format} {im.mode}')
    print('usdz ok', 'entries', names, 'usda', len(usda), 'bytes')

if __name__ == '__main__':
    main()
