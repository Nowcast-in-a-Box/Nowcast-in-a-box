"""Local OPERA+DPC VMI reader. Network retrieval belongs to orchestration."""

import numpy as np

from interfaces.data import ChannelSpec, DataCapabilities, SpatialSpec, VariableSpec
from interfaces.errors import ConstraintError
from utils.mlcast_zarr import MLCastZarrSource


class Source(MLCastZarrSource):
    CAPABILITIES = DataCapabilities(
        id="mlcast_opera_plus_it_vmi",
        version="1.0.0",
        title="OPERA + Italy DPC VMI",
        instrument="radar composite",
        channels=ChannelSpec(
            mode="closed",
            variables=(VariableSpec("vmi", "vertical_maximum_intensity", "dBZ"),),
        ),
        spatial=SpatialSpec(crop=True),
        native_cadence_minutes=5,
        formats=("zarr",),
    )

    NO_ECHO = -9998
    MISSING = -9999

    def _prepare_crop(self, dataset, field):
        if dataset.attrs.get("no_echo_value", self.NO_ECHO) != self.NO_ECHO:
            raise ConstraintError("Unexpected ArcoDataHub VMI no-echo code")
        if dataset.attrs.get("fill_value", self.MISSING) != self.MISSING:
            raise ConstraintError("Unexpected ArcoDataHub VMI missing code")
        # A global fill_value is not automatically decoded by xarray.
        mapping = field.attrs.get("grid_mapping")
        if mapping and mapping in dataset and mapping not in field.coords:
            field = field.assign_coords({mapping: dataset[mapping]})
        return field.where(field != self.MISSING)

    def load(self, request):
        bundle = super().load(request)
        for fields in bundle["data"].values():
            frame = fields["vmi"]
            # -9998 is documented covered/no echo, rather than missing coverage.
            frame.coords["no_echo_mask"] = (frame.dims, frame.values == self.NO_ECHO)
            frame.coords["valid_mask"] = (frame.dims, np.isfinite(frame.values))
        bundle["metadata"].update(
            no_echo_value=self.NO_ECHO,
            source_fill_value=self.MISSING,
            special_values_policy=(
                "Native values retained; -9998 is covered no echo and CF missing "
                "values decode to NaN. The model bridge maps only covered no echo "
                "to its configured dBZ floor."
            ),
        )
        return bundle


ADAPTER = Source()
