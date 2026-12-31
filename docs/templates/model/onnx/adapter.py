"""Adapter for a single ONNX tensor [1, time, y, x] with linear scaling."""

import json
from pathlib import Path

import numpy as np
from zarr_io import prepare_input, unpack_output

from interfaces.model import DeclaredModelAdapter
from utils.weights import file_sha256


class Adapter(DeclaredModelAdapter):
    declaration_path = Path("/model/declaration.json")

    def __init__(self):
        super().__init__()
        self.config = json.loads(
            self.declaration_path.with_name("backend.json").read_text()
        )
        self.scale = float(self.config["scale"])
        if not np.isfinite(self.scale) or self.scale <= 0:
            raise ValueError("scale must be finite and positive")
        self.clip = self.config["clip"]
        if self.clip is not None:
            lo, hi = self.clip
            if not np.isfinite([lo, hi]).all() or lo >= hi:
                raise ValueError("clip must be null or two ordered bounds")
        if type(self.config["reject_negative"]) is not bool:
            raise ValueError("reject_negative must be boolean")
        if self.input_requirements().allow_missing:
            raise ValueError("this template needs complete data")

    def prepare(self, observations):
        batch, history = prepare_input(self, observations)
        if self.config["reject_negative"] and np.any(batch < 0):
            raise ValueError("unexpected negative input")
        if self.clip is not None:
            batch = np.clip(batch, *self.clip)
        return batch / self.scale, history

    def predict(self, prepared, *, weights_path):
        import onnxruntime as ort

        if file_sha256(Path(weights_path)) != self.weights().sha256:
            raise ValueError("weight checksum mismatch")
        batch, history = prepared
        session = ort.InferenceSession(
            str(weights_path), providers=["CPUExecutionProvider"]
        )
        output = session.run(
            [self.config["output_name"]], {self.config["input_name"]: batch}
        )[0]
        if not np.isfinite(output).all():
            raise ValueError("non-finite backend output")
        decoded = output * self.scale
        if self.clip is not None:
            decoded = np.clip(decoded, *self.clip)
        return unpack_output(self, history, decoded)


ADAPTER = Adapter()
