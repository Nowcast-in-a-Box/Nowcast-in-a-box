"""Export six historical CMA CREF scans on the regional model grid."""

import argparse
from pathlib import Path

from adapters.__main__ import adapter_for
from adapters.cma_radar.source import _parse_utc
from utils.radar_observations import write_context


def export_context(data, start, output, *, center_lon=118.0, center_lat=32.0):
    """Use the first observation time, not the forecast initialization time."""
    event_id = _parse_utc(start).strftime("%Y%m%d")
    window, grid = adapter_for("cma_radar").read_window(
        Path(data),
        event_id,
        start,
        center_lon=center_lon,
        center_lat=center_lat,
        history_only=True,
    )
    return write_context(
        window,
        grid,
        Path(output),
        variable="reflectivity",
        standard_name="equivalent_reflectivity_factor",
        long_name="CMA composite reflectivity on the regional model grid",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument(
        "--start", required=True, help="UTC timestamp of the first scan"
    )
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--center-lon", type=float, default=118.0)
    parser.add_argument("--center-lat", type=float, default=32.0)
    args = parser.parse_args()
    export_context(
        args.data,
        args.start,
        args.output,
        center_lon=args.center_lon,
        center_lat=args.center_lat,
    )
    print(args.output)


if __name__ == "__main__":
    main()
