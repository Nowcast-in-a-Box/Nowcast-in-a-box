"""The forecasting path must not require verification frames."""

import unittest
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from adapters.cma_radar import source


class HistoryTest(unittest.TestCase):
    def test_history_and_retrospective(self):
        first = datetime(2024, 7, 5, 10)
        index = {
            first + timedelta(minutes=6 * i): SimpleNamespace(path=Path(f"{i}.bin"))
            for i in range(6)
        }
        args = Path("."), "20240705", "2024-07-05T10:00:00Z"
        with (
            patch.object(source, "_window_file_index", return_value=index),
            patch.object(source, "_regional_grid", return_value={}),
            patch.object(source, "read_cref") as read,
            patch.object(source, "_regrid", return_value=np.zeros((2, 2))),
        ):
            with self.assertRaises(FileNotFoundError):
                source.ADAPTER.read_window(*args)
            window, _ = source.ADAPTER.read_window(*args, history_only=True)
            self.assertEqual(read.call_count, 6)
            self.assertEqual(window["init_time"], "2024-07-05T10:30:00Z")
            self.assertEqual(len(window["target"]), 0)
            del index[first]
            with self.assertRaises(FileNotFoundError):
                source.ADAPTER.read_window(*args, history_only=True)
