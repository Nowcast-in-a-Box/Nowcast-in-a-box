"""Offline reader for the northern Italy 1 km EPSG:3035 cache."""
import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from utils.stored_fields import create_run

STEP = timedelta(minutes=5)
FMT = "%Y-%m-%dT%H%M"
DATA_ID = "mlcast_opera_plus_it_vmi"


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:00Z")


def reader():
    parser = argparse.ArgumentParser()
    for key in ("data", "event", "start", "runs", "id", "atlas-revision", "day"):
        parser.add_argument("--" + key)
    parser.add_argument("--list-samples", action="store_true")
    parser.add_argument("--check-window", action="store_true")
    parser.add_argument("--offset", type=int, default=0)
    parser.add_argument("--limit", type=int, default=500)
    args = parser.parse_args()
    files = {}
    for file in Path(args.data).glob("????-??-??T????.npy"):
        try:
            t = datetime.strptime(file.stem, FMT).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if not file.is_symlink():
            files[t] = file
    samples = []
    for start in sorted(files):
        event = start.strftime("%Y%m%d")
        if args.day and event != args.day.replace("-", ""):
            continue
        if not all(start+i*STEP in files for i in range(3)):
            continue
        samples.append(dict(event_id=event, context_start_time=iso(start),
                            init_time=iso(start+2*STEP), ready=True,
                            target_available=all(start+i*STEP in files for i in range(3,23))))
    if args.list_samples:
        print(json.dumps(dict(samples=samples[args.offset:args.offset+args.limit],
                              days=sorted({s["event_id"] for s in samples}), total=len(samples), latest_radar=iso(max(files)) if files else "")))
        return
    start = datetime.fromisoformat(args.start.replace("Z", "+00:00"))
    sample = next((s for s in samples if s["context_start_time"] == args.start and s["event_id"] == args.event), None)
    if args.check_window:
        print(json.dumps(sample or {"ready":False}))
        return
    if not sample:
        raise ValueError("Three consecutive VMI scans are required")
    def load(i):
        field = np.load(files[start+i*STEP], allow_pickle=False)
        if field.shape != (640,640):
            raise ValueError("Unexpected OPERA grid")
        return np.maximum(field[96:-96,96:-96][::-1], 0).astype("float32")
    context = np.stack([load(i) for i in range(3)])
    if not np.isfinite(context).all():
        raise ValueError("Missing radar coverage in the forecast domain")
    window = dict(**sample, data_id=DATA_ID, variable="vmi", unit="dBZ", row=0,
                  sample_id="opera@"+sample["init_time"], cadence_minutes=5,
                  context=context, context_times=[iso(start+i*STEP) for i in range(3)],
                  provenance={"source":"ArcoDataHub OPERA + DPC, CC BY-SA 4.0","floor_dbz":0})
    if sample["target_available"]:
        window.update(target=np.stack([load(i) for i in range(3,23)]),
                      target_times=[iso(start+i*STEP) for i in range(3,23)])
    grid = dict(crs="EPSG:3035",axis_units="m",source="OPERA + DPC VMI",
                x=4439500+1000*np.arange(-224,224), y=2433500+1000*np.arange(-223,225))
    create_run(args.runs,args.id,window,grid,atlas_revision=args.atlas_revision)


if __name__ == "__main__":
    import sys
    mode = sys.argv.pop(1)
    if mode == "reader":
        reader()
    elif mode == "pysteps_lk":
        from .pysteps_lk.run import main
        main()
    elif mode == "persistence":
        from .persistence.run import main
        main()
    else:
        raise ValueError("Unknown OPERA operation")
