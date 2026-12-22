# Замеры движка

Сравнивает способы собрать один и тот же ролик на конкретном компьютере. Нужны, чтобы выбирать путь по цифрам, а не на глаз.

```
node scripts/bench/ffmpeg-bench.cjs <ролик> <итог.json> 6.1=<ffmpeg 6.1.1> 9.1=<ffmpeg 9.1>
```

`electron/` проверяет путь без FFmpeg: декодер и кодировщик Chromium (WebCodecs) плюс шейдер WebGL2. Перед запуском положить туда
`mediabunny.min.cjs` из npm-пакета `mediabunny` (`dist/bundles/`).

```
electron scripts/bench/electron --clip=<ролик> --out=<итог.json>
```
