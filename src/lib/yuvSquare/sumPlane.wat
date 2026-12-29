;; Sums a square plane of bytes into out x out cells, sixteen bytes at a time.
;; Compiled into SUM_PLANE_WASM in consts.ts; a test fails when the two differ.
;;
;; Memory, all set up by the caller:
;;   0      u32[out + 1]   where each cell's run of rows and columns starts
;;   4096   u16[...]       scratch: one running total per column
;;   65536  u32[out * out] the sums, written here
(module
  (memory (export "memory") 2)
  (func (export "sum")
    (param $src i32) (param $stride i32) (param $side i32) (param $out i32)
    (local $cellY i32) (local $y i32) (local $yEnd i32) (local $row i32)
    (local $x i32) (local $cellX i32) (local $xEnd i32) (local $sum i32)
    (local $dst i32) (local $scratchBytes i32) (local $at i32) (local $bytes v128)
    ;; Two bytes a column, rounded up to whole vectors.
    (local.set $scratchBytes
      (i32.shl
        (i32.and (i32.add (local.get $side) (i32.const 15)) (i32.const -16))
        (i32.const 1)))
    (local.set $dst (i32.const 65536))
    (block $done
      (loop $cells
        (br_if $done (i32.ge_u (local.get $cellY) (local.get $out)))
        (memory.fill (i32.const 4096) (i32.const 0) (local.get $scratchBytes))
        (local.set $y (i32.load (i32.shl (local.get $cellY) (i32.const 2))))
        (local.set $yEnd
          (i32.load offset=4 (i32.shl (local.get $cellY) (i32.const 2))))
        ;; Add this cell's rows together, column by column.
        (block $rowsDone
          (loop $rows
            (br_if $rowsDone (i32.ge_u (local.get $y) (local.get $yEnd)))
            (local.set $row
              (i32.add (local.get $src)
                (i32.mul (local.get $y) (local.get $stride))))
            (local.set $x (i32.const 0))
            (block $rowDone
              (loop $columns
                (br_if $rowDone (i32.ge_u (local.get $x) (local.get $side)))
                (local.set $bytes
                  (v128.load align=1
                    (i32.add (local.get $row) (local.get $x))))
                (local.set $at
                  (i32.add (i32.const 4096)
                    (i32.shl (local.get $x) (i32.const 1))))
                (v128.store align=1 (local.get $at)
                  (i16x8.add
                    (v128.load align=1 (local.get $at))
                    (i16x8.extend_low_i8x16_u (local.get $bytes))))
                (v128.store offset=16 align=1 (local.get $at)
                  (i16x8.add
                    (v128.load offset=16 align=1 (local.get $at))
                    (i16x8.extend_high_i8x16_u (local.get $bytes))))
                (local.set $x (i32.add (local.get $x) (i32.const 16)))
                (br $columns)))
            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br $rows)))
        ;; Then add each cell's run of columns.
        (local.set $cellX (i32.const 0))
        (block $cellsAcrossDone
          (loop $cellsAcross
            (br_if $cellsAcrossDone
              (i32.ge_u (local.get $cellX) (local.get $out)))
            (local.set $x (i32.load (i32.shl (local.get $cellX) (i32.const 2))))
            (local.set $xEnd
              (i32.load offset=4 (i32.shl (local.get $cellX) (i32.const 2))))
            (local.set $sum (i32.const 0))
            (block $runDone
              (loop $run
                (br_if $runDone (i32.ge_u (local.get $x) (local.get $xEnd)))
                (local.set $sum
                  (i32.add (local.get $sum)
                    (i32.load16_u offset=4096
                      (i32.shl (local.get $x) (i32.const 1)))))
                (local.set $x (i32.add (local.get $x) (i32.const 1)))
                (br $run)))
            (i32.store (local.get $dst) (local.get $sum))
            (local.set $dst (i32.add (local.get $dst) (i32.const 4)))
            (local.set $cellX (i32.add (local.get $cellX) (i32.const 1)))
            (br $cellsAcross)))
        (local.set $cellY (i32.add (local.get $cellY) (i32.const 1)))
        (br $cells)))))
