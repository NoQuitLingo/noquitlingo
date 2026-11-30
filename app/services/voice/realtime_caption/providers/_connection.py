from websockets.asyncio.client import connect


class FixedEndpointConnect(connect):
    def process_redirect(self, exc: Exception) -> Exception:
        # Never follow a redirect outside the disclosed caption destination.
        return exc
