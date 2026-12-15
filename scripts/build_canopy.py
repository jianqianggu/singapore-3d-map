#!/usr/bin/env python3
"""Extract Singapore tree crowns from Meta & WRI High Resolution Canopy Height COGs.

Downloads only the byte ranges intersecting Singapore from the two EPSG:3857
BigTIFF tiles covering the island, detects local canopy peaks, estimates crown
radii, and packs them into 2 km x 2 km binary tiles under data/canopy/.
"""

import argparse
import json
import math
import os
import struct
import urllib.request
import zlib
from collections import defaultdict
import numpy as np

ORIGIN_LNG = 103.82
ORIGIN_LAT = 1.35
EARTH_RADIUS = 6_378_137.0
COS_ORIGIN = math.cos(math.radians(ORIGIN_LAT))

# Singapore + nearby islands (Jurong, Sentosa, Pulau Ubin, Tekong), excluding Johor & Batam.
SG_POLYGON = [
    (103.60, 1.25),
    (103.63, 1.35),
    (103.68, 1.44),
    (103.77, 1.472),
    (103.85, 1.468),
    (103.92, 1.425),
    (104.00, 1.445),
    (104.09, 1.42),
    (104.05, 1.32),
    (103.86, 1.23),
    (103.68, 1.21),
]
SG_BBOX = (103.59, 1.21, 104.09, 1.475)

QUADKEYS = ["132232213", "132232231"]
BASE_URL = "https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{qk}.tif"
HEADER_BYTES = 1_049_600

TILE_SIZE = 2000
QUANT_SCALE = 4  # 0.25 m resolution
BAND_ROWS = 2048
OVERLAP = 16
MIN_CROWN_SPACING = 6.5


def lnglat_to_3857(lng, lat):
    x = math.radians(lng) * EARTH_RADIUS
    y = math.log(math.tan(math.pi / 4.0 + math.radians(lat) / 2.0)) * EARTH_RADIUS
    return x, y


ORIGIN_3857 = lnglat_to_3857(ORIGIN_LNG, ORIGIN_LAT)


def merc3857_to_local(x, y):
    return (x - ORIGIN_3857[0]) * COS_ORIGIN, (ORIGIN_3857[1] - y) * COS_ORIGIN


def local_to_lnglat(lx, ly):
    x = ORIGIN_3857[0] + lx / COS_ORIGIN
    y = ORIGIN_3857[1] - ly / COS_ORIGIN
    lng = math.degrees(x / EARTH_RADIUS)
    lat = math.degrees(2.0 * math.atan(math.exp(y / EARTH_RADIUS)) - math.pi / 2.0)
    return lng, lat


def point_in_polygon(x, y, poly):
    inside = False
    j = len(poly) - 1
    for i, (xi, yi) in enumerate(poly):
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def fetch_range(url, start, end, out_path=None):
    req = urllib.request.Request(url, headers={"Range": f"bytes={start}-{end}"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        if out_path is None:
            return resp.read()
        tmp_path = out_path + ".part"
        downloaded = 0
        total = end - start + 1
        with open(tmp_path, "wb") as f:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                f.write(chunk)
                downloaded += len(chunk)
        if downloaded != total:
            raise IOError(f"Short read for {url}: got {downloaded}, expected {total}")
        os.replace(tmp_path, out_path)
        return None


def parse_bigtiff_header(data):
    if data[:2] != b"II" or struct.unpack("<H", data[2:4])[0] != 43:
        raise ValueError("Expected little-endian BigTIFF")
    ifd_off = struct.unpack("<Q", data[8:16])[0]
    count = struct.unpack("<Q", data[ifd_off:ifd_off + 8])[0]
    tags = {}
    for i in range(count):
        off = ifd_off + 8 + i * 20
        tag, typ, cnt = struct.unpack("<HHQ", data[off:off + 12])
        raw = data[off + 12:off + 20]
        val_q = struct.unpack("<Q", raw)[0]
        tags[tag] = (typ, cnt, val_q, raw)

    def read_int(tag):
        typ, cnt, val_q, raw = tags[tag]
        return struct.unpack("<H", raw[:2])[0] if typ == 3 else struct.unpack("<I", raw[:4])[0]

    def read_u64_array(tag):
        typ, cnt, val_q, _ = tags[tag]
        fmt = "<{}Q" if typ == 16 else "<{}I"
        size = 8 if typ == 16 else 4
        return list(struct.unpack(fmt.format(cnt), data[val_q:val_q + cnt * size]))

    width = read_int(256)
    height = read_int(257)
    scale = struct.unpack("<3d", data[tags[33550][2]:tags[33550][2] + 24])
    tie = struct.unpack("<6d", data[tags[33922][2]:tags[33922][2] + 48])
    offsets = read_u64_array(273)
    counts = read_u64_array(279)
    return {
        "width": width,
        "height": height,
        "scale": [scale[0], scale[1]],
        "origin": [tie[3], tie[4]],
        "offsets": offsets,
        "counts": counts,
    }


def download_tiles(cache_dir):
    os.makedirs(cache_dir, exist_ok=True)
    x0, y0 = lnglat_to_3857(SG_BBOX[0], SG_BBOX[1])
    x1, y1 = lnglat_to_3857(SG_BBOX[2], SG_BBOX[3])

    for qk in QUADKEYS:
        strips_path = os.path.join(cache_dir, f"{qk}_strips.bin")
        meta_path = os.path.join(cache_dir, f"{qk}_meta.json")
        if os.path.exists(strips_path) and os.path.getsize(strips_path) > 0 and os.path.exists(meta_path):
            print(f"Using cached {strips_path}")
            continue

        url = BASE_URL.format(qk=qk)
        print(f"Fetching header for {qk}...")
        hdr_bytes = fetch_range(url, 0, HEADER_BYTES - 1)
        info = parse_bigtiff_header(hdr_bytes)
        ox, oy = info["origin"]
        sx, sy = info["scale"]

        r_top = max(0, int((oy - y1) / sy) - OVERLAP)
        r_bot = min(info["height"] - 1, int((oy - y0) / sy) + OVERLAP)
        c_left = max(0, int((x0 - ox) / sx) - OVERLAP)
        c_right = min(info["width"] - 1, int((x1 - ox) / sx) + OVERLAP)

        offsets = info["offsets"][r_top:r_bot + 1]
        counts = info["counts"][r_top:r_bot + 1]
        min_byte = min(offsets)
        max_byte = max(o + c for o, c in zip(offsets, counts))

        total_mb = (max_byte - min_byte) / 1e6
        print(f"Downloading {qk} rows {r_top}..{r_bot} ({total_mb:.2f} MB)...")
        fetch_range(url, min_byte, max_byte - 1, out_path=strips_path)

        meta = {
            "qk": qk,
            "width": info["width"],
            "height": info["height"],
            "scale": info["scale"],
            "origin": info["origin"],
            "r_top": r_top,
            "r_bot": r_bot,
            "c_left": c_left,
            "c_right": c_right,
            "rel_offsets": [o - min_byte for o in offsets],
            "counts": counts,
        }
        with open(meta_path, "w") as f:
            json.dump(meta, f)
        print(f"Saved {strips_path} and {meta_path}")


def decode_band(sources, row_specs, c_left, c_right):
    cols = c_right - c_left + 1
    band = np.zeros((len(row_specs), cols), dtype=np.uint8)
    for i, (qk, rel_idx) in enumerate(row_specs):
        meta, f = sources[qk]
        off = meta["rel_offsets"][rel_idx]
        cnt = meta["counts"][rel_idx]
        if cnt == 0:
            continue
        f.seek(off)
        raw = zlib.decompress(f.read(cnt))
        row = np.cumsum(np.frombuffer(raw, dtype=np.uint8), dtype=np.uint8)
        band[i] = row[c_left:c_right + 1]
    return band


def smooth_3x3(arr):
    f = arr.astype(np.float32)
    h_pad = np.pad(f, ((0, 0), (1, 1)), mode="edge")
    horiz = 0.25 * h_pad[:, :-2] + 0.5 * h_pad[:, 1:-1] + 0.25 * h_pad[:, 2:]
    v_pad = np.pad(horiz, ((1, 1), (0, 0)), mode="edge")
    return 0.25 * v_pad[:-2, :] + 0.5 * v_pad[1:-1, :] + 0.25 * v_pad[2:, :]


def local_max_7x7(score, core_start, core_end):
    sub = score[max(0, core_start - 3):min(score.shape[0], core_end + 3), :]
    h_pad = np.pad(sub, ((0, 0), (3, 3)), mode="constant", constant_values=-1.0)
    row_max = h_pad[:, :-6]
    for dx in range(1, 7):
        row_max = np.maximum(row_max, h_pad[:, dx:dx + sub.shape[1]])
    v_pad = np.pad(row_max, ((3, 3), (0, 0)), mode="constant", constant_values=-1.0)
    win_max = v_pad[:-6, :]
    for dy in range(1, 7):
        win_max = np.maximum(win_max, v_pad[dy:dy + sub.shape[0], :])

    offset = core_start - max(0, core_start - 3)
    core_len = core_end - core_start
    core_score = score[core_start:core_end, :]
    core_win = win_max[offset:offset + core_len, :]
    return core_score == core_win


DIRS = [(0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1), (-1, 0), (-1, 1)]
DIR_DISTS = [math.hypot(dr, dc) for dr, dc in DIRS]


def estimate_radius(raw, smooth, r, c, peak_h, pixel_m):
    rows, cols = raw.shape
    thresh = max(2, 0.5 * peak_h)
    dists = []
    for (dr, dc), step_len in zip(DIRS, DIR_DISTS):
        prev_s = smooth[r, c]
        reached = 10.0
        for k in range(1, 11):
            rr = r + dr * k
            cc = c + dc * k
            if rr < 0 or rr >= rows or cc < 0 or cc >= cols:
                reached = k - 0.5
                break
            cur_s = smooth[rr, cc]
            if raw[rr, cc] < thresh or cur_s > prev_s + 1.0:
                reached = k - 0.5
                break
            prev_s = cur_s
        dists.append(reached * step_len * pixel_m)
    rad = float(np.median(dists))
    return max(2.0, min(11.0, rad))


def space_crowns(crowns, min_dist):
    if not crowns:
        return []
    crowns.sort(key=lambda item: item[2], reverse=True)
    cell = min_dist
    grid = defaultdict(list)
    kept = []
    min_d2 = min_dist * min_dist
    for x, y, h, r in crowns:
        ix = int(math.floor(x / cell))
        iy = int(math.floor(y / cell))
        too_close = False
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                for kx, ky in grid.get((ix + dx, iy + dy), ()):
                    if (kx - x) ** 2 + (ky - y) ** 2 < min_d2:
                        too_close = True
                        break
                if too_close:
                    break
            if too_close:
                break
        if too_close:
            continue
        kept.append((x, y, h, r))
        grid[(ix, iy)].append((x, y))
    return kept


def process_tiles(cache_dir, out_dir):
    metas = {}
    files = {}
    for qk in QUADKEYS:
        with open(os.path.join(cache_dir, f"{qk}_meta.json")) as f:
            metas[qk] = json.load(f)
        files[qk] = open(os.path.join(cache_dir, f"{qk}_strips.bin"), "rb")

    try:
        sx, sy = metas[QUADKEYS[0]]["scale"]
        ox = metas[QUADKEYS[0]]["origin"][0]
        c_left = min(m["c_left"] for m in metas.values())
        c_right = max(m["c_right"] for m in metas.values())
        pixel_m = sx * COS_ORIGIN

        # Build continuous north-to-south row table across both quadkey slices.
        all_rows = []
        for qk in QUADKEYS:
            m = metas[qk]
            oy_qk = m["origin"][1]
            for idx, r_global in enumerate(range(m["r_top"], m["r_bot"] + 1)):
                y_3857 = oy_qk - (r_global + 0.5) * sy
                all_rows.append((qk, idx, y_3857))

        sources = {qk: (metas[qk], files[qk]) for qk in QUADKEYS}
        col_indices = np.arange(c_left, c_right + 1, dtype=np.float64)
        x_3857_cols = ox + (col_indices + 0.5) * sx
        lx_cols = (x_3857_cols - ORIGIN_3857[0]) * COS_ORIGIN

        tiles = defaultdict(list)
        total_peaks = 0

        for start in range(0, len(all_rows), BAND_ROWS):
            end = min(len(all_rows), start + BAND_ROWS)
            pad_start = max(0, start - OVERLAP)
            pad_end = min(len(all_rows), end + OVERLAP)

            row_specs = [(qk, idx) for qk, idx, _ in all_rows[pad_start:pad_end]]
            raw = decode_band(sources, row_specs, c_left, c_right)

            core_start = start - pad_start
            core_end = core_start + (end - start)

            smooth = smooth_3x3(raw)
            rows_abs = np.arange(pad_start, pad_end, dtype=np.uint32)[:, None]
            cols_abs = np.arange(c_left, c_right + 1, dtype=np.uint32)[None, :]
            tie = (((rows_abs * 73856093) ^ (cols_abs * 19349663)) & 0xFFFF) * 1e-9
            score = np.where(raw >= 3, smooth + tie, -1.0)

            peaks = local_max_7x7(score, core_start, core_end) & (raw[core_start:core_end, :] >= 3)
            pr_rel, pc_rel = np.nonzero(peaks)
            total_peaks += len(pr_rel)

            for r_off, c in zip(pr_rel, pc_rel):
                r_band = core_start + int(r_off)
                c = int(c)
                y_3857 = all_rows[pad_start + r_band][2]
                lx = float(lx_cols[c])
                ly = float((ORIGIN_3857[1] - y_3857) * COS_ORIGIN)
                lng, lat = local_to_lnglat(lx, ly)
                if not point_in_polygon(lng, lat, SG_POLYGON):
                    continue
                h = float(raw[r_band, c])
                rad = estimate_radius(raw, smooth, r_band, c, h, pixel_m)
                tx = int(math.floor(lx / TILE_SIZE))
                ty = int(math.floor(ly / TILE_SIZE))
                tiles[(tx, ty)].append((lx, ly, h, rad))

            print(f"Processed rows {start}..{end}/{len(all_rows)} (peaks so far: {total_peaks})")
    finally:
        for f in files.values():
            f.close()

    os.makedirs(out_dir, exist_ok=True)
    for name in os.listdir(out_dir):
        if name.endswith(".bin") or name == "index.json":
            os.remove(os.path.join(out_dir, name))

    tile_names = []
    total_crowns = 0
    total_bytes = 0
    all_kept = []

    for (tx, ty) in sorted(tiles):
        kept = space_crowns(tiles[(tx, ty)], MIN_CROWN_SPACING)
        if not kept:
            continue
        buf = bytearray()
        x0 = tx * TILE_SIZE
        y0 = ty * TILE_SIZE
        for lx, ly, h, rad in kept:
            dx_q = min(TILE_SIZE * QUANT_SCALE - 1, max(0, int(round((lx - x0) * QUANT_SCALE))))
            dy_q = min(TILE_SIZE * QUANT_SCALE - 1, max(0, int(round((ly - y0) * QUANT_SCALE))))
            h_q = min(255, max(1, int(round(h * QUANT_SCALE))))
            r_q = min(255, max(1, int(round(rad * QUANT_SCALE))))
            buf += struct.pack("<HHBB", dx_q, dy_q, h_q, r_q)
        tname = f"{tx}_{ty}"
        tpath = os.path.join(out_dir, f"{tname}.bin")
        with open(tpath, "wb") as f:
            f.write(buf)
        tile_names.append(tname)
        total_crowns += len(kept)
        total_bytes += len(buf)
        all_kept.extend(kept)

    index = {
        "source": "Meta & WRI High Resolution Canopy Height Maps (CC BY 4.0)",
        "url": "https://registry.opendata.aws/dataforgood-fb-forests/",
        "origin": [ORIGIN_LNG, ORIGIN_LAT],
        "tileSize": TILE_SIZE,
        "scale": 1.0 / QUANT_SCALE,
        "recordBytes": 6,
        "count": total_crowns,
        "tiles": tile_names,
    }
    with open(os.path.join(out_dir, "index.json"), "w") as f:
        json.dump(index, f, indent=2)

    print(f"\nBuilt {total_crowns} crowns across {len(tile_names)} tiles ({total_bytes / 1e6:.2f} MB)")
    spots = [
        ("Marina Bay", 103.8565, 1.2834),
        ("Botanic Gardens", 103.8150, 1.3125),
        ("Bukit Timah", 103.7764, 1.3547),
        ("Bishan Park", 103.8440, 1.3630),
    ]
    for label, lng, lat in spots:
        sx_l, sy_l = merc3857_to_local(*lnglat_to_3857(lng, lat))
        near = [h for lx, ly, h, _ in all_kept if (lx - sx_l) ** 2 + (ly - sy_l) ** 2 <= 600 ** 2]
        if near:
            print(f"  {label} (r<=600m): {len(near)} crowns, mean {np.mean(near):.1f} m, max {max(near):.0f} m")
        else:
            print(f"  {label} (r<=600m): 0 crowns")


def main():
    parser = argparse.ArgumentParser(description="Build tiled Singapore canopy data from Meta & WRI CHM.")
    parser.add_argument("--cache-dir", default="/tmp/chm_cache", help="Directory for downloaded GeoTIFF strips")
    parser.add_argument("--out", default="data/canopy", help="Output directory for binary canopy tiles")
    parser.add_argument("--download-only", action="store_true")
    parser.add_argument("--process-only", action="store_true")
    args = parser.parse_args()

    if not args.process_only:
        download_tiles(args.cache_dir)
    if not args.download_only:
        process_tiles(args.cache_dir, args.out)


if __name__ == "__main__":
    main()
