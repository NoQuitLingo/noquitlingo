"""Spawn-importable transcript barrier without API/router test imports."""


def hold_prepared(prepare, entered, release):
    """Run the actual parser in the actual child, then retain its workspace."""
    result = prepare()
    assert result.path.exists()
    entered.set()
    if not release.wait(45):
        raise RuntimeError("test native barrier was not released")
    assert result.path.exists()
    return result
