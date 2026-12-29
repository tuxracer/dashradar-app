# Remote scanning

Remote scanning has a computer run the detection model in place of the phone. The phone still owns the camera and decides what to scan and when; it sends each scan's 512x512 square to the computer and gets the detections back. A desktop GPU answers in about 60 ms where a phone takes 500 ms or more, so the detector can scan several times a second instead of once.

It is a developer-only prototype. The typical setup is a phone in a car on a cellular connection and a computer somewhere else, so the link runs across the internet and the phone's upload is the slow leg. Two devices on one Wi-Fi network is a bench setup for isolating a stage, not the case to tune for.

## Using it

1. Open the app at `/host` on the computer. It shows a pairing QR code and its own build in the header.
2. Turn on Developer options on the phone, then point the phone's camera at the code and accept the confirmation.
3. The status-bar pill on the phone walks through the link's steps and reads REMOTE once the computer is answering frames.

Keep the host's tab in front. Chrome slows a background tab, and the host's share of each scan roughly triples. Both sides should run the same build; each screen shows both commits so a stale one is easy to spot.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Pairing | `src/lib/remotePairing` | Mints the host's room and secret, and reads them from a pairing link |
| Link | `src/lib/remoteLink` | Joins the room, tracks the connection, sends frames and receives answers |
| Phone-side worker | `src/lib/remoteWorker` | Stands in front of the real worker and routes each frame to the host or to it |
| Frame codec | `src/lib/remoteFrameCodec` | Reads the scan square, runs the scene check, encodes the frame |
| Pixel conversion | `src/lib/yuvSquare` | Shrinks and converts a camera frame's own pixels without a canvas |
| Host | `src/lib/remoteHost`, `HostScreen` | Loads the model the phone asks for and answers each frame |
| Readout | `RemoteScreen`, `RemoteReadout`, `RemoteIndicator` | Shows the link's state and where each scan's time went |

The detection engine does not know any of this exists. It sees one worker answering one frame at a time, and learns only that a reply was `remote`.

## Pairing and the link

The two sides meet through [Trystero](https://trystero.dev/). Public relays introduce them, and everything after that travels over a direct WebRTC data channel between the two devices. No frame passes through a server.

```mermaid
sequenceDiagram
    participant P as Phone
    participant R as Public relay
    participant C as Computer
    P->>R: looking for room X
    C->>R: looking for room X
    R-->>P: the computer's address
    R-->>C: the phone's address
    Note over P,C: direct data channel opens, the relay is done
    P->>C: hello, load this model
    C-->>P: status: loading, then ready
```

The pairing link is `/pair#<room>.<secret>`. The secret encrypts the introduction, and it rides in the URL fragment because a browser never sends that part to a server, which keeps it out of request logs. Opening a pairing link always asks before it is stored, since a link is enough to point the camera's frames at whoever made it.

There is no TURN relay configured. A network that blocks direct connections leaves the phone scanning on its own.

Chrome withholds the local network from a page until asked, and does not ask on its own for a WebRTC connection. Both sides therefore ask up front: the host on load, and a paired phone before anything else.

## One scan

```mermaid
sequenceDiagram
    participant E as Engine
    participant W as Phone-side worker
    participant C as Computer
    E->>W: frame to scan
    W->>W: read the square, check the scene
    alt scene has not changed
        W-->>E: skipped
    else
        W->>W: encode as JPEG
        W->>C: earlier pieces, one message each
        W->>C: last piece, as the scan request
        C->>C: join, decode, run the model
        C-->>W: detections and the computer's own timing
        W->>W: contact cutout and saved frame, if wanted
        W-->>E: detections, marked remote
    end
```

**Reading the square.** Where it can, the phone copies the square straight out of the camera's own frame and shrinks and converts it in its own code. Every canvas read of a captured frame stalled about 50 ms on the Android phone this was measured on, whatever its size, while the frame's own memory copied out in a few milliseconds. The canvas remains the fallback for any frame this path cannot read exactly: an unexpected pixel format, a turned or mirrored frame, or a square smaller than the model's input. The square is read from the frame playing at that moment, slightly later than the one the engine captured.

**The scene check runs on the phone.** A frame that has not changed is never uploaded. The phone-side worker keeps its own baseline per scan position, and the host is told to scan whatever arrives.

**Sending in pieces.** Trystero sends a payload as a single message only while it and its metadata fit in 16,384 bytes. Anything larger becomes a transfer that the other side must accept first, which costs a round trip before any picture bytes move. So the phone cuts each frame into pieces of `FRAME_PIECE_BYTES`, sends all but the last as ordinary messages, and sends the last as the scan request. The frame is handed to Trystero as bytes, never as a `Blob`, because a `Blob` is read with a wait that would let pieces leave out of order.

**The answer.** The host returns the detections, the worker's timing, and its own decode and total time. The contact cutout and any saved frame are made on the phone, from the frame the phone still holds.

## When the link fails

The phone's own worker always loads the model, so a failure costs one slow scan and never a missed one.

- A frame the host does not answer within `REMOTE_SCAN_TIMEOUT_MS`, or answers with an error, is handed to the local worker as the same frame.
- A host that fails one frame is not sent the next. The phone asks it for its status again, and resumes when it reports ready.
- A host missing a piece of a frame waits `PIECE_WAIT_MS` for it, then refuses the frame.

## Pacing

The local scan floor and rest exist to protect the phone's GPU, which a remote scan did not use. A reply marked `remote` therefore waits only until `REMOTE_MIN_FRAME_INTERVAL_MS` has passed since the frame was posted. In practice a scan takes longer than that, so the interval between scans is simply how long one takes end to end. The first local reply falls back to the usual floor and rest at once.

That leaves the phone with no thermal floor on remote scans. Each one still costs a capture, an encode and an upload, and the heat and data cost of doing that several times a second on a dash-mounted phone has not been measured. Treat anything that shortens the interval as a thermal change.

## Privacy

This is one of two paths that send camera frames off the device. Three things gate it:

- The room is only joined while Developer options are on. With them off there is no host and every frame is scanned on the phone.
- A pairing link is confirmed before it is stored.
- The link's state is always on the glass: the status-bar pill names the step it is on, and tapping it opens the Remote scanning screen.

## Seeing where the time goes

The Remote scanning screen on the phone and the host page show the same breakdown of the last answered frame. The phone's screen pauses scanning while it is open, so it shows one frozen frame; the host page updates live, one frame behind, because only the phone can add up a frame's full timing and it sends that along with the next frame.

| Row | Measured by | Notes |
| --- | --- | --- |
| Frame sent | Phone | Format, size, and how many pieces |
| Phone build, Computer build | Each side | A mismatch explains most odd readings |
| Read from | Phone | `camera …` for the direct read, `canvas` for the fallback |
| Cut and check the square | Phone | With the copy and the shrink-and-convert shown separately |
| Encode | Phone | |
| Network, both ways | Derived | The phone's wait minus the computer's total, so it also holds any queueing |
| Decode, Model, Other work on the computer | Computer | |
| Cutout and saved frame | Phone | |
| Network, last 30 frames | Host page only | Typical value and range, since one frame swings widely |
| Connection path, round trip | The connection's own stats | Same network, across the internet, or through a relay |

Read several frames before blaming a stage. Single frames have ranged from 30 to 190 ms of network time on the same Wi-Fi.

## What it costs today

Readings and their conditions are in [Performance.md](Performance.md#remote-scanning). In short:

- On one Wi-Fi network a scan is about 160 ms: roughly 90 ms on the computer, 40 ms on the phone, and 30 ms of network.
- Across the internet from a phone on cellular the network is still the largest share, at about 170 ms in the one reading taken since frames went in pieces.
- The model itself is about 60 ms either way, and is the part no change here will shorten.

## Not done yet

- **Smaller frames for cellular.** Upload is the slow leg there. A lower JPEG quality would cut the bytes, at a cost in fine detail that has not been checked against detections of distant vehicles.
- **The wait for the next camera frame.** The engine waits for a new frame before each capture, up to one frame interval that the breakdown does not show.
- **The computer's other work.** About 30 ms per scan beyond decode and the model, not yet explained.
- **The shrink-and-convert loop.** About 25 to 37 ms of plain JavaScript on the phone.
- **Heat and battery.** Not measured at any remote scan rate.
- **A TURN relay**, for networks that block direct connections.
