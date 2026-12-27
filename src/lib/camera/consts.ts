/**
 * Requested camera frame rate. Detection consumes about one frame a second, but
 * the sensor and ISP run at the granted rate all session, so halving the default
 * halves that draw. Not lower on purpose: auto-exposure stretches shutter time
 * toward the frame period, and long shutters motion-blur the night frames the
 * model needs sharp. Verify a change on a dash-mounted device, day and night.
 */
export const CAMERA_FRAME_RATE = 15;

/**
 * Back camera preferred, as a square at roughly twice the model's input edge:
 * comfortably above the input on a camera that grants less than asked, and a
 * saved frame keeps more detail than the model read. Inference runs on a fixed
 * input either way, so the extra cost is capture power, which CAMERA_FRAME_RATE
 * bounds.
 */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 1024 },
    height: { ideal: 1024 },
    frameRate: { ideal: CAMERA_FRAME_RATE },
  },
};

/**
 * The whole wide frame, which a sweep needs: the default asks for a square,
 * which the browser cuts from the middle of the sensor, so there is nothing
 * beside it to step across. The cost is capture power, which only a phone on a
 * dash can measure.
 */
export const CAMERA_CONSTRAINTS_WIDE: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
    frameRate: { ideal: CAMERA_FRAME_RATE },
  },
};

/**
 * The wide frame at 4K, so a saved frame holds a distant vehicle in enough
 * pixels to label. The model still reads 512, and a camera that cannot deliver
 * 4K grants the nearest size it has.
 */
export const CAMERA_CONSTRAINTS_4K: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 3840 },
    height: { ideal: 2160 },
    frameRate: { ideal: CAMERA_FRAME_RATE },
  },
};
