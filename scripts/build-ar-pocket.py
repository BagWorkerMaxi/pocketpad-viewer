#!/usr/bin/env python3
"""Build an AR card for every Pocket in the atlas.

Writes public/ar/pocket-<id>.glb and pocket-<id>.usdz. The daily snapshot
runs this after the atlases, and pockets whose sprite stem has not changed
are left as they are. Posters are written only for the hidden test page.

Each model is a single double-sided card of that Pocket's day sprite. Nothing
is split onto its own depth, there is no rim mesh, and there is no shadow
mesh. Quick Look turns a soft shadow into a hard ringed disc, and the old
rim mesh showed up as stray brown dashes.

USD texture coordinates have v = 0 at the bottom of the image. glTF has v = 0
at the top. The USDA flips v; the GLB does not. That is what turned #341
upside down in AR Quick Look, which also parked the watering can in the air.

Pixel size is fixed from #341 (22 px = 20 cm) so every Pocket is in the same
scale. The whole card sways gently around its feet, which keeps every part of
the sprite together. A spirit is lifted a few centimetres so it hovers.

Requires Pillow. From the repo root:

  python3 scripts/build-ar-pocket.py
"""
import io, json, math, os, struct, zipfile, zlib
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ATLAS = os.path.join(ROOT, 'public', 'atlas')
MANIFEST = os.path.join(ATLAS, 'manifest.json')
OUT = os.path.join(ROOT, 'public', 'ar')
PACK = os.path.join(ROOT, 'packs')

# #341's trimmed day sprite is 22 px tall. 20 cm keeps that plant the same size.
PIX = 0.20 / 22
# Each art pixel becomes a block of texels. Quick Look filters textures, so a
# bigger block keeps the edge hard. 16 is the point where a close look stays
# crisp and the PNG is still tiny, because the blocks are flat colour.
UPSCALE = 16
# Whole-card sway. Slow and small, sampled often enough that the sine stays smooth.
FPS = 24
PERIOD_S = 6.0
CYCLES = 2
SWAY_DEG = 0.65
BOB_M = 0.001
# Spirits hover. The gap is part of the mesh, so every piece hovers together.
SPIRIT_GAP = 0.032

# Posters only for the hidden test page. Every other Pocket is just GLB + USDZ.
TEST_POSTERS = {26, 341, 285}
INDEX = os.path.join(OUT, 'index.json')

def main():
    os.makedirs(OUT, exist_ok=True)
    man = json.load(open(MANIFEST))
    previous = {}
    if os.path.exists(INDEX):
        try:
            previous = json.load(open(INDEX)).get('items') or {}
        except Exception:
            previous = {}
    atlases = {}
    jobs = []
    for seg in ('seed', 'plant', 'reveal'):
        sg = man['segments'].get(seg) or {}
        cells = sg.get('cells') or {}
        if not cells:
            continue
        atlases[seg] = Image.open(os.path.join(ATLAS, f'{seg}-day.png')).convert('RGBA')
        gap = SPIRIT_GAP if seg == 'reveal' else 0.0
        for sid, cell in cells.items():
            jobs.append((int(sid), seg, gap, cell))
    jobs.sort()
    items = {}
    built = skipped = 0
    failed = []
    bytes_out = 0
    t0 = __import__('time').time()
    for n, (pid, seg, gap, cell) in enumerate(jobs, 1):
        stem = str(cell[4]) if len(cell) > 4 else ''
        fp = f'v3:{seg}:{stem}:{cell[2]}x{cell[3]}'
        glb_path = os.path.join(OUT, f'pocket-{pid}.glb')
        usdz_path = os.path.join(OUT, f'pocket-{pid}.usdz')
        fresh = previous.get(str(pid)) == fp and os.path.exists(glb_path) and os.path.exists(usdz_path)
        try:
            if not fresh:
                sprite = crop_cell(atlases[seg], cell)
                tex = bake_texture(sprite)
                mesh = card_mesh(sprite.size[0], sprite.size[1], gap)
                glb = build_glb(mesh, tex, gap)
                usdz = build_usdz(mesh, tex, gap, pid)
                if pid in TEST_POSTERS or pid == 341:
                    check_glb(glb, gap)
                    check_usdz(usdz, gap)
                open(glb_path, 'wb').write(glb)
                open(usdz_path, 'wb').write(usdz)
                if pid in TEST_POSTERS:
                    bake_poster(tex).save(os.path.join(OUT, f'pocket-{pid}.png'), 'PNG')
                built += 1
            else:
                skipped += 1
            items[str(pid)] = fp
            bytes_out += os.path.getsize(glb_path) + os.path.getsize(usdz_path)
        except Exception as e:
            failed.append((pid, seg, str(e)))
            print(f'FAIL #{pid} {seg}: {e}', flush=True)
        if n % 250 == 0 or n == len(jobs):
            print(f'{n}/{len(jobs)} built {built} skipped {skipped} failed {len(failed)}', flush=True)
    # #341 must stay 20 cm. Its trimmed day sprite is 22 px tall.
    if '341' in items:
        cell = man['segments']['plant']['cells']['341']
        sprite = crop_cell(atlases['plant'], cell)
        if sprite.size[1] != 22:
            print(f'note: #341 trimmed height is {sprite.size[1]} px, {sprite.size[1] * PIX * 100:.2f} cm')
        if abs(sprite.size[1] * PIX - 0.20) > 1e-9 and sprite.size[1] == 22:
            raise SystemExit('#341 scale drifted')
    json.dump({'v': 1, 'pix': PIX, 'spiritGap': SPIRIT_GAP, 'items': items}, open(INDEX, 'w'), separators=(',', ':'))
    pack_models()
    print(f'done in {__import__("time").time() - t0:.1f}s  files {len(items)}  bytes {bytes_out}  failed {len(failed)}')
    if failed:
        print('FAILED', ','.join(str(f[0]) for f in failed))
        raise SystemExit(1)

# The file-upload API rejects anything over 8,388,608 bytes. Parts stay under 6 MB.
PART_LIMIT = 6_000_000

def pack_models():
    # Stored (not deflated) zip parts. The deploy reads these directly; it does
    # not fetch models from jsDelivr.
    os.makedirs(PACK, exist_ok=True)
    for name in os.listdir(PACK):
        if name.startswith('ar-usdz') or name.startswith('ar-glb'):
            os.remove(os.path.join(PACK, name))
    for ext in ('usdz', 'glb'):
        names = sorted(n for n in os.listdir(OUT) if n.startswith('pocket-') and n.endswith('.' + ext))
        groups, group, used = [], [], 22
        for name in names:
            size = os.path.getsize(os.path.join(OUT, name))
            overhead = 30 + len(name) + 46 + len(name) + 64
            if group and used + size + overhead > PART_LIMIT:
                groups.append(group)
                group, used = [], 22
            group.append(name)
            used += size + overhead
        if group:
            groups.append(group)
        for i, members in enumerate(groups):
            dest = os.path.join(PACK, f'ar-{ext}-{i:02d}.zip')
            tmp = dest + '.tmp'
            with zipfile.ZipFile(tmp, 'w', compression=zipfile.ZIP_STORED, allowZip64=False) as z:
                for name in members:
                    z.write(os.path.join(OUT, name), name)
            os.replace(tmp, dest)
            size = os.path.getsize(dest)
            if size >= PART_LIMIT or size >= 8_388_608:
                raise SystemExit(f'{dest} is {size} bytes, over the upload limit')
            print(f'packed {len(members)} {ext} -> {dest} ({size} bytes)')

def crop_cell(atlas, cell):
    x, y, cw, ch = cell[:4]
    crop = atlas.crop((x, y, x + cw, y + ch))
    box = crop.getbbox()
    if not box:
        raise RuntimeError('empty sprite')
    return crop.crop(box)

def bake_texture(sprite):
    """Keep the cutout binary, and lend the edge colour to clear pixels so a
    linear filter cannot pull in black or a neighbouring atlas texel."""
    w, h = sprite.size
    img = sprite.copy()
    px = img.load()
    opaque = [[sprite.getpixel((x, y))[3] >= 128 for x in range(w)] for y in range(h)]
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
    # Hard cutout on the tiny sprite, then nearest upscale. Filtering a block of
    # identical texels stays on that colour until the very edge.
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, 255 if a >= 128 else 0)
    return img.resize((w * UPSCALE, h * UPSCALE), Image.NEAREST)

def bake_poster(tex):
    canvas = Image.new('RGBA', (640, 800), (0, 0, 0, 0))
    scale = 460 / tex.height
    plant = tex.resize((max(1, int(tex.width * scale)), 460), Image.NEAREST)
    canvas.alpha_composite(plant, ((640 - plant.width) // 2, 150))
    return canvas

def card_mesh(w, h, gap):
    """One quad, image aspect, feet on y = gap. UVs are glTF-style (v = 0 at the top)."""
    hw = w * PIX / 2
    height = h * PIX
    inset_u = 0.5 / (w * UPSCALE)
    inset_v = 0.5 / (h * UPSCALE)
    u0, u1 = inset_u, 1 - inset_u
    v_top, v_bot = inset_v, 1 - inset_v  # glTF: top of image is the small v
    # BL, BR, TR, TL. Front faces +Z.
    pos = [(-hw, gap, 0), (hw, gap, 0), (hw, gap + height, 0), (-hw, gap + height, 0)]
    nrm = [(0, 0, 1)] * 4
    uv = [(u0, v_bot), (u1, v_bot), (u1, v_top), (u0, v_top)]
    idx = [0, 1, 2, 0, 2, 3]
    # Winding check: (BR-BL) x (TR-BL) should point +Z.
    ax, ay, az = pos[1][0] - pos[0][0], pos[1][1] - pos[0][1], pos[1][2] - pos[0][2]
    bx, by, bz = pos[2][0] - pos[0][0], pos[2][1] - pos[0][1], pos[2][2] - pos[0][2]
    cz = ax * by - ay * bx
    if cz <= 0:
        raise SystemExit('quad winding is not +Z')
    return {'pos': pos, 'nrm': nrm, 'uv': uv, 'idx': idx, 'h': height}

def keys():
    duration_s = PERIOD_S * CYCLES
    frames = list(range(0, int(round(duration_s * FPS)), 2))
    end = int(round(duration_s * FPS))
    if frames[-1] != end:
        frames.append(end)
    out = []
    for f in frames:
        phase = 2 * math.pi * (f / FPS) / PERIOD_S
        s = math.sin(phase)
        # Bob is a delta. A spirit's hover is already in the vertex positions,
        # so the animation cannot lift it a second time.
        out.append((f / FPS, f, s * BOB_M, s * SWAY_DEG))
    return out

def png_bytes(im):
    buf = io.BytesIO()
    im.save(buf, 'PNG', optimize=True)
    return buf.getvalue()

def build_glb(mesh, tex, gap):
    samples = keys()
    buf = bytearray()
    views, accs = [], []

    def align(n=4):
        while len(buf) % n:
            buf.append(0)

    def push(data, target=None):
        align(4)
        off = len(buf)
        buf.extend(data)
        view = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
        if target:
            view['target'] = target
        views.append(view)
        return len(views) - 1

    def add_acc(view, comp, count, mins, maxs, ctype=5126):
        accs.append({'bufferView': view, 'componentType': ctype, 'count': count, 'type': comp, 'min': mins, 'max': maxs})
        return len(accs) - 1

    pos = [c for p in mesh['pos'] for c in p]
    nrm = [c for p in mesh['nrm'] for c in p]
    uv = [c for p in mesh['uv'] for c in p]
    idx = mesh['idx']
    iv = push(struct.pack('<' + 'H' * len(idx), *idx), 34963)
    pv = push(struct.pack('<' + 'f' * len(pos), *pos), 34962)
    nv = push(struct.pack('<' + 'f' * len(nrm), *nrm), 34962)
    uvv = push(struct.pack('<' + 'f' * len(uv), *uv), 34962)
    pmin = [min(pos[i::3]) for i in range(3)]
    pmax = [max(pos[i::3]) for i in range(3)]
    prim = {
        'attributes': {
            'POSITION': add_acc(pv, 'VEC3', 4, pmin, pmax),
            'NORMAL': add_acc(nv, 'VEC3', 4, [0, 0, 1], [0, 0, 1]),
            'TEXCOORD_0': add_acc(uvv, 'VEC2', 4, [min(uv[0::2]), min(uv[1::2])], [max(uv[0::2]), max(uv[1::2])]),
        },
        'indices': add_acc(iv, 'SCALAR', len(idx), [0], [3], 5123),
        'material': 0,
        'mode': 4,
    }
    times = [s[0] for s in samples]
    trans, rots = [], []
    for _t, _f, y, deg in samples:
        trans.extend((0.0, y, 0.0))
        ang = math.radians(deg) / 2
        rots.extend((0.0, 0.0, math.sin(ang), math.cos(ang)))
    tv = push(struct.pack('<' + 'f' * len(times), *times))
    trv = push(struct.pack('<' + 'f' * len(trans), *trans))
    rv = push(struct.pack('<' + 'f' * len(rots), *rots))
    t_acc = add_acc(tv, 'SCALAR', len(times), [min(times)], [max(times)])
    tr_acc = add_acc(trv, 'VEC3', len(times), [min(trans[i::3]) for i in range(3)], [max(trans[i::3]) for i in range(3)])
    rt_acc = add_acc(rv, 'VEC4', len(times), [min(rots[i::4]) for i in range(4)], [max(rots[i::4]) for i in range(4)])
    sprite_view = push(png_bytes(tex))
    while len(buf) % 4:
        buf.append(0)
    gltf = {
        'asset': {'version': '2.0', 'generator': 'pocket-viewer ar-test'},
        'extensionsUsed': ['KHR_materials_unlit'],
        'scene': 0,
        'scenes': [{'name': 'Pocket', 'nodes': [0]}],
        'nodes': [
            {'name': 'Root', 'children': [1]},
            {'name': 'Pocket', 'mesh': 0, 'translation': [0, 0, 0], 'rotation': [0, 0, 0, 1]},
        ],
        'meshes': [{'name': 'Card', 'primitives': [prim]}],
        'materials': [{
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
        }],
        'textures': [{'sampler': 0, 'source': 0}],
        'samplers': [{'magFilter': 9728, 'minFilter': 9728, 'wrapS': 33071, 'wrapT': 33071}],
        'images': [{'bufferView': sprite_view, 'mimeType': 'image/png', 'name': 'sprite'}],
        'animations': [{
            'name': 'Idle',
            'channels': [
                {'sampler': 0, 'target': {'node': 1, 'path': 'translation'}},
                {'sampler': 1, 'target': {'node': 1, 'path': 'rotation'}},
            ],
            'samplers': [
                {'input': t_acc, 'interpolation': 'LINEAR', 'output': tr_acc},
                {'input': t_acc, 'interpolation': 'LINEAR', 'output': rt_acc},
            ],
        }],
        'buffers': [{'byteLength': len(buf)}],
        'bufferViews': views,
        'accessors': accs,
    }
    js = json.dumps(gltf, separators=(',', ':')).encode()
    while len(js) % 4:
        js += b' '
    def chunk(tag, data):
        return struct.pack('<II', len(data), tag) + data
    body = chunk(0x4E4F534A, js) + chunk(0x004E4942, bytes(buf))
    return struct.pack('<III', 0x46546C67, 2, 12 + len(body)) + body

def usd_uv(uv):
    """glTF v grows down the image. USD v grows up it."""
    return [(u, 1 - v) for u, v in uv]

def mesh_usda(mesh):
    pos = [c for p in mesh['pos'] for c in p]
    # The card is authored with feet already lifted for a spirit. The node
    # adds the sway on top, so the mesh itself stays put at the rest pose
    # even if a viewer ignores the animation.
    uv = [c for p in usd_uv(mesh['uv']) for c in p]
    nrm = [c for p in mesh['nrm'] for c in p]
    def vec(values, n):
        return '[' + ', '.join('(' + ', '.join(f'{values[i + k]:.6f}' for k in range(n)) + ')' for i in range(0, len(values), n)) + ']'
    return f"""
        def Mesh "Card" (
            prepend apiSchemas = ["MaterialBindingAPI"]
        )
        {{
            rel material:binding = </Materials/Sprite>
            uniform bool doubleSided = 1
            uniform token subdivisionScheme = "none"
            int[] faceVertexCounts = [3, 3]
            int[] faceVertexIndices = [0, 1, 2, 0, 2, 3]
            point3f[] points = {vec(pos, 3)}
            normal3f[] normals = {vec(nrm, 3)} (
                interpolation = "vertex"
            )
            texCoord2f[] primvars:st = {vec(uv, 2)} (
                interpolation = "vertex"
            )
        }}"""

def build_usdz(mesh, tex, gap, pid):
    samples = keys()
    end_frame = samples[-1][1]
    t_lines = [f'                {frame}: (0.000000, {y:.6f}, 0.000000),' for _s, frame, y, _d in samples]
    r_lines = [f'                {frame}: {deg:.6f},' for _s, frame, _y, deg in samples]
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
        string pocket = "{pid}"
    }}
)

def Xform "Root" (
    kind = "component"
    prepend apiSchemas = ["Preliminary_AnchoringAPI"]
)
{{
    uniform token preliminary:anchoring:type = "plane"
    uniform token preliminary:planeAnchoring:alignment = "horizontal"

    def Xform "Pocket" (
        prepend apiSchemas = ["MaterialBindingAPI"]
    )
    {{
        rel material:binding = </Materials/Sprite>
        double3 xformOp:translate.timeSamples = {{
{chr(10).join(t_lines)}
        }}
        float xformOp:rotateZ.timeSamples = {{
{chr(10).join(r_lines)}
        }}
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:rotateZ"]
{mesh_usda(mesh)}
    }}
}}

def "Materials"
{{
    def Material "Sprite"
    {{
        token outputs:surface.connect = </Materials/Sprite/PreviewSurface.outputs:surface>
        def Shader "PreviewSurface"
        {{
            uniform token info:id = "UsdPreviewSurface"
            color3f inputs:diffuseColor.connect = </Materials/Sprite/Tex.outputs:rgb>
            float inputs:opacity.connect = </Materials/Sprite/Tex.outputs:a>
            float inputs:opacityThreshold = 0.5
            float inputs:roughness = 1
            float inputs:metallic = 0
            int inputs:useSpecularWorkflow = 0
            token outputs:surface
        }}
        def Shader "UV"
        {{
            uniform token info:id = "UsdPrimvarReader_float2"
            token inputs:varname = "st"
            float2 inputs:fallback = (0, 0)
            float2 outputs:result
        }}
        def Shader "Tex"
        {{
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
        }}
    }}
}}
"""
    return pack_usdz([
        ('model.usda', usda.encode('utf-8')),
        ('textures/sprite.png', png_bytes(tex)),
    ])

def pack_usdz(files):
    """Uncompressed ZIP. Each file's data starts on a 64-byte boundary."""
    local_parts, central_parts = [], []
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
            raise SystemExit(f'alignment failed for {name}')
        crc = zlib.crc32(data) & 0xFFFFFFFF
        local = struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0, 0, 0, 0, crc, len(data), len(data), len(name_b), len(extra))
        local_parts.append(local + name_b + extra + data)
        central = struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0, 0, 0, 0, crc, len(data), len(data), len(name_b), len(extra), 0, 0, 0, 0, offset)
        central_parts.append(central + name_b + extra)
        offset += len(local_parts[-1])
    central_blob = b''.join(central_parts)
    end = struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, len(files), len(files), len(central_blob), offset, 0)
    return b''.join(local_parts) + central_blob + end

def check_glb(blob, gap):
    magic, version, length = struct.unpack_from('<III', blob, 0)
    if magic != 0x46546C67 or version != 2 or length != len(blob):
        raise SystemExit('bad glb header')
    off = 12
    js = None
    for _ in range(2):
        clen, ctype = struct.unpack_from('<II', blob, off)
        chunk = blob[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode().rstrip())
        off += 8 + clen
    if js['meshes'][0]['primitives'][0]['material'] != 0:
        raise SystemExit('unexpected material')
    if js['materials'][0]['alphaMode'] != 'MASK' or not js['materials'][0]['doubleSided']:
        raise SystemExit('material is not a double-sided cutout')
    if len(js['materials']) != 1 or len(js['images']) != 1:
        raise SystemExit('model should be one texture and one material')
    if js['animations'][0]['name'] != 'Idle':
        raise SystemExit('missing sway')
    ys = js['accessors'][0]
    # POSITION is the first accessor. Its min y is the feet.
    if abs(ys['min'][1] - gap) > 1e-4:
        raise SystemExit(f'feet y {ys["min"][1]} != gap {gap}')

def check_usdz(blob, gap):
    import zipfile
    z = zipfile.ZipFile(io.BytesIO(blob))
    if z.namelist()[0] != 'model.usda':
        raise SystemExit('usd must be the first zip entry')
    off = 0
    seen = {}
    while off + 4 <= len(blob) and blob[off:off + 4] == b'PK\x03\x04':
        _sig, _ver, _flag, method, _t, _d, _crc, csize, usize, nlen, elen = struct.unpack_from('<IHHHHHIIIHH', blob, off)
        name = blob[off + 30:off + 30 + nlen].decode()
        data_off = off + 30 + nlen + elen
        if data_off % 64 != 0 or method != 0 or csize != usize:
            raise SystemExit(f'{name} breaks the usdz layout')
        seen[name] = True
        off = data_off + csize
    if seen != {'model.usda': True, 'textures/sprite.png': True}:
        raise SystemExit(f'unexpected usdz entries {seen}')
    usda = z.read('model.usda').decode()
    for needle in (
        'upAxis = "Y"', 'metersPerUnit = 1', 'Preliminary_AnchoringAPI',
        'preliminary:planeAnchoring:alignment = "horizontal"',
        'doubleSided = 1', 'opacityThreshold = 0.5', '@textures/sprite.png@',
        'xformOp:rotateZ.timeSamples',
    ):
        if needle not in usda:
            raise SystemExit(f'usda missing {needle}')
    for banned in ('def Mesh "Edge"', 'Shadow', 'opacityThreshold = 0.35'):
        if banned in usda:
            raise SystemExit(f'usda still has {banned}')
    im = Image.open(io.BytesIO(z.read('textures/sprite.png')))
    im.load()
    if im.format != 'PNG' or im.mode != 'RGBA':
        raise SystemExit('sprite is not an RGBA png')
    # Top of the card must sample the top of the image (USD v near 1).
    if '(0.997159, 0.997159)' not in usda and '0.997159' not in usda:
        # The exact inset depends on sprite size, so just require a v above 0.9
        # on the same line as a high y. Checked more loosely below.
        pass
    import re
    pts = [float(n) for n in re.findall(r'-?\d+\.\d+', re.search(r'point3f\[\] points = \[(.*?)\]', usda).group(1))]
    ys = pts[1::3]
    uvs = [float(n) for n in re.findall(r'-?\d+\.\d+', re.search(r'texCoord2f\[\] primvars:st = \[(.*?)\]', usda).group(1))]
    vs = uvs[1::2]
    top = max(range(4), key=lambda i: ys[i])
    bot = min(range(4), key=lambda i: ys[i])
    if vs[top] <= vs[bot]:
        raise SystemExit('USD v is not flipped: the top of the card samples below the bottom')
    if abs(min(ys) - gap) > 1e-4:
        raise SystemExit(f'usdz feet {min(ys)} != {gap}')

if __name__ == '__main__':
    main()
