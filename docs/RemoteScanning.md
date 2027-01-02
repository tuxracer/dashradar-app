# Remote scanning

Normally the phone runs the detection model itself, and a scan takes half a second or more. With remote scanning, a computer runs the model instead. The phone sends it a picture, the computer sends back what it found, and a scan takes a fraction of the time because a desktop GPU is so much faster.

Everything else stays on the phone. It still owns the camera and still decides what to scan and when. Only the model moves.

This is a developer-only prototype. The setup it is meant for is a phone in a car, on a cellular connection, with the computer somewhere else. Having both on the same Wi-Fi network is handy for testing but is not the case to tune for.

## Setting it up

1. On the computer, open the app at `/host`. It shows a QR code.
2. On the phone, turn on Developer options.
3. Point the phone's camera at the QR code and accept the prompt.

The pill in the phone's status bar shows the connection being made, and reads REMOTE once the computer is answering.

Two things to know while it runs. Keep the host's tab in front, because Chrome slows down background tabs and the computer's part of each scan takes about three times as long. And make sure both sides are on the same build; each screen shows both commits so you can tell.

## How the two devices connect

The phone and the computer do not know each other's addresses, so something has to introduce them. That is the job of [Trystero](https://trystero.dev/), the library this is built on.

Both devices contact a public relay server and say which room they are looking for. The relay passes each one the other's address. They then open a connection directly to each other, and the relay is no longer involved. From that point every picture goes straight from the phone to the computer. Nothing passes through a server.

The QR code is a link of the form `/pair#<room>.<secret>`. The room is how the two find each other on the relay, and the secret encrypts what they say there. The secret sits after the `#` because browsers never send that part of a URL to a server, so it cannot end up in a request log.

Once connected, the phone tells the computer which model to load, and the computer reports back when it is ready.

A few limits worth knowing:

- If a network blocks direct connections, the two cannot link, and the phone just scans on its own. There is no fallback relay for the pictures themselves.
- Chrome does not let a page reach devices on the local network until the user agrees, and it does not ask by itself. So both the host page and a paired phone ask for that permission as soon as they load.

## What happens on each scan

![One remote scan: the phone takes a camera frame, cuts the square and encodes it, the computer runs the model, and the phone shows the result.](images/remote-scan.svg)

The picture and the detections travel directly between the two devices. In more detail:

1. The detection engine hands over a frame to scan, as it would for the phone's own model.
2. The phone reads the 512x512 square the model needs out of the camera frame.
3. It checks whether the scene has changed since the last scan of that area. If not, it stops here and nothing is sent.
4. It encodes the square as a JPEG.
5. It sends the JPEG to the computer.
6. The computer decodes it, runs the model, and sends back the detections along with how long its own work took.
7. If a detection needs a close-up picture or a saved frame, the phone makes it from the frame it still has.
8. The detections go back to the engine, marked as having come from the computer.

The engine does not know any of this is happening. To it there is still one worker that answers one frame at a time. The code that sits in between is `src/lib/remoteWorker`.

Two of those steps are done in an unusual way, for speed.

### Reading the square (step 2)

The obvious way to get pixels out of a camera frame in a browser is to draw it onto a canvas and read the canvas back. On the Android phone this was measured on, that read stalled for about 50 ms every time, even for a tiny area.

So the phone skips the canvas where it can. It copies the square directly out of the camera's own frame, which takes a millisecond or two, then shrinks it and converts it to color in its own code (`src/lib/yuvSquare`). The slow half of that, adding up millions of camera pixels, is a small hand-written WebAssembly routine that handles sixteen at a time. Where a browser cannot run it, plain JavaScript does the same sums more slowly, and the Read from row ends in `wasm` when the fast one is in use.

That path only handles frames it can read exactly. If the frame is in an unexpected pixel format, is stored rotated or mirrored, or the square is smaller than 512 pixels, the phone uses the canvas after all.

One side effect: the square comes from whatever frame the camera is showing at that instant, which is a few milliseconds later than the frame the engine captured.

### Sending the picture (step 5)

Trystero sends anything up to 16,384 bytes as a single message. Anything larger it treats as a file transfer: it first asks the other side whether it will accept it, waits for the answer, and only then sends the data. That question and answer cost a full trip there and back before any of the picture has moved.

A typical frame is 20 to 50 kB, so nearly every one was being sent that slow way.

To avoid it, the phone cuts each JPEG into pieces of 14,000 bytes or less. Each piece is small enough to go as an ordinary message. The last piece is sent as the scan request itself, and the computer joins them back together.

The pieces have to be given to Trystero as raw bytes. Given a `Blob`, it reads it in a way that can let pieces leave out of order.

## Video mode

Everything above describes sending one picture per scan. The Remote scanning screen has a switch for a second way: send the computer a video stream and let it scan on its own.

The reason is latency. With pictures, each scan waits for a full trip to the computer and back, so on a slow connection the phone cannot scan faster than the connection allows. With video, the computer always has a recent frame and scans as fast as its GPU can, whatever the connection is doing. Each answer is still about as old as before. There are just more of them.

How it works:

1. The phone adds the camera's stream to the connection it already has with the computer. The browser's video encoder shrinks it by a whole number, to the smallest size whose short edge is still at least 512 pixels (960x540 from a 4K camera).
2. The phone tells the computer which squares of the view it is scanning. With the sweep on there are two or more, side by side.
3. The computer scans those squares in turn, always from the newest frame, and sends each result to the phone the moment it is ready. Nobody asks for them.
4. On the phone, the detection engine runs exactly as before. Each time it asks for a scan of a square, it is handed the computer's next result for that square. A result is used once and is dropped if it has sat for more than a moment.

A closer look at a sighting still goes as a picture. It needs the camera's full-resolution pixels, which the shrunken video does not carry.

In video mode the full view is never sent as pictures. Until the computer's first result arrives, and whenever the stream stops answering, the phone scans the full view itself, and goes back to the computer's results as soon as they resume.

Things to know about video mode:

- The picture is compressed harder than the JPEGs are, most of all when the whole view is moving. What that does to detections of distant vehicles has not been measured.
- The encoder is told to drop frames before it shrinks the picture when the connection is short, because a scan needs every pixel and can do without a frame. If the picture does arrive smaller than 512 pixels on its short edge, the computer refuses to scan it and the phone scans for itself.
- The phone uploads the whole camera view continuously, not only the squares it would have sent, and keeps doing so while the settings screen is open.
- The phone's screen shows the age of the last answer: how long ago the camera saw the frame it came from. The computer's browser works out when each frame was captured from the stream's own timestamps, the computer sends the frame's age with the result, and the phone adds half the connection's round trip for the trip back plus the time the result waited to be used. It is an estimate, and it is the number to compare with a picture scan's total. Where the browser cannot say when a frame was captured, the age starts at its arrival instead and the row says it leaves out the phone's encoding.
- The host page shows the video it is receiving, its size, frame rate and bitrate, and how many scans a second it is getting. The phone's screen shows what it is sending and whether the encoder is being held back.

## When something goes wrong

The phone always loads the model too, even while a computer is doing the scanning. That is what makes failures harmless: there is always something ready to scan the frame.

If the computer does not answer a frame in time, or answers with an error, the phone scans that same frame itself. No frame is skipped. The phone then stops sending frames to the computer and asks it for its status, and only resumes once the computer says it is ready again.

If a piece of a frame goes missing, the computer waits briefly for it, then refuses the frame, and the phone scans it as above.

## How fast it scans

When the phone runs the model itself, it deliberately rests between scans to keep its GPU from overheating. A scan answered by the computer did not use the phone's GPU, so that rest is skipped. The next scan starts almost as soon as the last one is answered.

In practice this means the time between scans is simply how long one scan takes from start to finish.

It also means nothing is limiting how hard the phone works in this mode. Each scan still costs it a camera read, an encode and an upload, several times a second. Nobody has measured what that does to heat and battery on a phone mounted on a dash, so any change that makes scans more frequent should be checked there.

As soon as the phone scans a frame itself, the usual rest applies again.

### Recording on the computer

The host page has a Save video switch. While it is on and a phone is streaming video, the computer records that stream, so the phone does not have to encode and store a recording of its own on top of the one it is already sending.

What it keeps is the stream as it arrived, not the camera's picture: 960x540 from a 4K camera, already compressed once for the connection, and missing whatever the connection dropped. A recording made on the phone is far sharper. There is nothing to record in picture mode, and nothing while the link is down, so a drive through a dead spot has a gap in it.

The video is kept in the browser's storage on the computer as five-minute clips, about the last two hours of them, and the page lists them to play, download or erase. The switch is off until someone turns it on and is remembered across reloads.

## Privacy

Remote scanning sends camera frames off the phone, which the app otherwise never does outside one other developer feature. So:

- It only connects while Developer options are on. Turn them off and every frame is scanned on the phone.
- Opening a pairing link always asks first. A link is all it takes to point the camera's frames at someone else's computer, so it must never take effect silently.
- The status-bar pill always shows the state of the connection.
- The computer stores nothing it is sent unless its Save video switch is on. While it is writing video it tells the phone, and the Remote scanning screen shows it on the "Computer saving video" row. That row is the computer's own word, so still only pair with a computer you control.

## Seeing where the time goes

Tapping the status-bar pill opens the Remote scanning screen, which breaks the most recent scan down into stages. The host page shows the same breakdown.

The two behave a little differently. Scanning pauses while the phone's screen is open, so it shows one frozen scan. The host page keeps updating as you drive, but runs one scan behind: only the phone can add up a scan's full timing, and it sends that to the computer along with the next frame.

| Row | What it tells you |
| --- | --- |
| Frame sent | The size, and how many pieces it went in |
| Phone build, Computer build | Which commit each side is running |
| Read from | `camera` if the fast read was used, `canvas` if it fell back |
| Cut and check the square | Reading the square and checking the scene, with the two halves of the read shown underneath |
| Encode | Making the JPEG |
| Network, both ways | Time not accounted for by either device, so mostly travel |
| Decode, Model, Other work on the computer | The computer's own share |
| Cutout and saved frame | Extra pictures the phone makes after the answer |
| Network, last 30 frames | Host page only: the typical network time and its range |
| Connection path and round trip | Whether the link is on one network or across the internet, and its raw latency |

The network row is worked out rather than measured. It is how long the phone waited, minus how long the computer says it spent. Anything stuck in a queue on either side lands in that row too.

Do not read much into a single scan. On the same Wi-Fi network, the network row has come out anywhere from 30 to 190 ms from one scan to the next. That is why the host page has the 30-frame row.

## How it performs today

The readings and the conditions they were taken in are in [Performance.md](Performance.md#remote-scanning). Roughly:

On one Wi-Fi network, a scan takes about 160 ms. Around 90 ms of that is the computer, 40 ms is the phone, and 30 ms is the network.

Across the internet with the phone on cellular, the network is the biggest part, about 170 ms in the one reading taken so far.

The model itself is about 60 ms in both cases. Nothing in this code will make that shorter.

## What is still open

- Video mode is new and unmeasured: its effect on detections, its scan rate on cellular, and its data use all need readings.

- Smaller frames for cellular. Upload is the slow part there, and lowering the JPEG quality would cut the bytes. It would also lose fine detail, and that has not been checked against detections of distant vehicles.
- The engine waits for a new camera frame before each scan. That wait can be up to a frame long and does not show in the breakdown.
- The computer spends about 30 ms per scan on something other than decoding and the model. Nobody has looked at what.
- Heat and battery use have not been measured.
- There is no relay for networks that block direct connections.
