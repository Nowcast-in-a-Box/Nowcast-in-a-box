"""Product identifiers for the single-quantity radar forecast writers."""

_PRODUCTS = {
    "rain_rate": "precipitation_rate",
    "RR": "precipitation_rate",
    "SRI": "precipitation_rate",
    "reflectivity": "composite_reflectivity",
    "CREF": "composite_reflectivity",
    "dbz": "radar_reflectivity",
    "DBZH": "radar_reflectivity",
    "vmi": "vertical_maximum_intensity",
    "VMI": "vertical_maximum_intensity",
}


def forecast_product(variable_id: str) -> str:
    """Preserve canonical output identifiers supplied by other adapters."""
    if not isinstance(variable_id, str) or not variable_id.strip():
        raise ValueError("expected an output variable identifier")
    return _PRODUCTS.get(variable_id, variable_id)
