"""Use the browser and signed-in app HTTP contracts against a real test DB."""

CLIENT = "noquitlingo-extension"
EXTENSION_ID = "a" * 32
PAIRING = "/api/auth/extension/pairing"
DEVICES = "/api/auth/extension/devices"


async def begin_pairing(client, headers):
    start = await client.post(
        f"{PAIRING}/start",
        json={"client_id": CLIENT, "extension_id": EXTENSION_ID},
        headers={"Origin": f"chrome-extension://{EXTENSION_ID}"},
    )
    assert start.status_code == 200
    request = start.json()
    inspected = await client.post(
        f"{PAIRING}/inspect", json={"code": request["code"]}, headers=headers
    )
    assert inspected.status_code == 200
    return request["secret"], {"approval_token": inspected.json()["approval_token"]}


async def approve_pairing(client, headers):
    secret, proof = await begin_pairing(client, headers)
    response = await client.post(f"{PAIRING}/approve", json=proof, headers=headers)
    assert response.status_code == 204
    return secret, proof


async def claim_pairing(client, secret, *, confirm=True):
    return await client.post(
        f"{PAIRING}/claim", json={"secret": secret, "confirm": confirm}
    )
