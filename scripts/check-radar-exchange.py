"""Run the radar exchange precheck from any directory, without private fixtures."""

import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GUIDE = ROOT / "docs/guides/radar-exchange"


def main():
    sys.path.insert(0, str(ROOT))
    # unittest discovery otherwise prepends tests/ and shadows the adapters package.
    sys.path.insert(1, str(ROOT / "tests"))
    suite = unittest.TestSuite()
    for name in (
        "test_projected_exchange.py",
        "test_radar_observations.py",
        "test_zarr_fields.py",
        "test_zarr_runner.py",
    ):
        if not (ROOT / "tests" / name).is_file():
            raise FileNotFoundError(name)
        tests = unittest.TestLoader().loadTestsFromName(Path(name).stem)
        if not tests.countTestCases():
            raise RuntimeError(f"No tests found in {name}")
        suite.addTests(tests)
    report = unittest.TextTestRunner(verbosity=2).run(suite)
    if not report.wasSuccessful() or report.skipped:
        raise SystemExit(
            "Integration test failure or skipped test. Check the guide dependencies."
        )
    for args in (["-m", "unittest", "-v", "test_exchange"], ["test_tutorial.py"]):
        subprocess.run([sys.executable, *args], cwd=GUIDE, check=True)
    print("PASS radar exchange, including all documented quick start commands")


if __name__ == "__main__":
    main()
