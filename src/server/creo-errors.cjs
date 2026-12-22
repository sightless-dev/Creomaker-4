'use strict';
/* What went wrong, in plain words. Windows, macOS, the network and FFmpeg answer with codes and English phrases; the
   ones that people really meet are told here in Russian together with what to do next. The original text belongs in the
   log of the job, so the cause can still be found. */
const known = [
  [/^spawn .*ENOENT/, 'не найден FFmpeg', 'Переустановите CreoMaker.'],
  [/^spawn /, 'антивирус или система не дают запустить FFmpeg', 'Разрешите CreoMaker в антивирусе и повторите.'],
  [/ENOSPC|no space left on device|disk quota exceeded/i, 'на диске закончилось место', 'Освободите место и повторите.'],
  [/EBUSY|ETXTBSY|resource busy|used by another process/i, 'файл занят другой программой', 'Закройте её и повторите.'],
  [/EPERM|EACCES|EROFS|permission denied|operation not permitted|read-only file system/i, 'нет доступа к файлу или папке', 'Проверьте права доступа или выберите другую папку.'],
  [/ENAMETOOLONG|file ?name too long/i, 'слишком длинный путь к файлу', 'Выберите папку с более коротким путём.'],
  [/ENOENT|no such file or directory/i, 'файл или папка не найдены', 'Возможно, их переместили, удалили или отключили диск.'],
  [/ENOMEM|cannot allocate memory|out of memory/i, 'не хватило памяти', 'Закройте другие программы и повторите.'],
  [/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|socket hang up/, 'нет связи с сервером', 'Проверьте интернет и повторите.'],
  [/(decoder|codec)\b.*\b(not found|unsupported|not (currently )?supported)|(unknown|unsupported) (decoder|codec)/i, 'этот формат файла не поддерживается', 'Сохраните его в MP4 (H.264) и добавьте снова.'],
  [/moov atom not found|invalid data found|EBML header|could not find codec parameters|does not contain any stream|partial file|truncat/i, 'файл повреждён или скачан не до конца', 'Скачайте или сохраните его ещё раз.']
];
const text = error => String(error?.message || error || '').trim();
/** Our own messages are already plain; only a system error or the output of FFmpeg is looked up. */
const find = error => typeof error?.code === 'string' || /^(FFmpeg: |spawn |E[A-Z]{3,}\b)/.test(text(error)) ? known.find(([pattern]) => pattern.test(text(error)) || pattern.test(error?.code)) : undefined;
/** The last meaningful line of FFmpeg, without its «[mov,mp4 @ 0x…]» prefix. */
const lastLine = error => text(error).replace(/^FFmpeg: /, '').split(/\r?\n/).map(line => line.replace(/^\[[^\]]*@ 0x[\da-f]+\]\s*/i, '').trim()).filter(Boolean).at(-1)?.slice(0, 200);
const isFFmpeg = error => text(error).startsWith('FFmpeg: ');

/** The short form, for brackets after a file name: «клип.mp4» (файл повреждён или скачан не до конца). */
function reason(error) {
  const hit = find(error);
  if (hit) return hit[1];
  return (lastLine(error) || 'неизвестная ошибка').replace(/^[А-ЯЁ](?=[а-яё]* )/, letter => letter.toLowerCase()).replace(/(?<!\.)\.$/, '');
}
/** Whole sentences, for a message of its own. */
function plain(error) {
  if (error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError) return 'Внутренняя ошибка CreoMaker. Повторите, а если не поможет, перезапустите программу.';
  const hit = find(error);
  if (hit) return hit[1][0].toUpperCase() + hit[1].slice(1) + '. ' + hit[2];
  return isFFmpeg(error) ? 'FFmpeg не справился с файлом: ' + lastLine(error) : text(error) || 'Неизвестная ошибка.';
}
/** One error for a batch in which some files failed. `failed` is a list of { name, cause }. */
function batchError(failed, total) {
  const rest = failed.length - 3;
  return Object.assign(Error('Не удалось обработать ' + failed.length + ' из ' + total + ': ' + failed.slice(0, 3).map(f => '«' + f.name + '» (' + reason(f.cause) + ')').join('; ')
    + (rest > 0 ? ' и ещё ' + rest : '') + '.' + (failed.length < total ? ' Остальные файлы сохранены.' : '')), { details: failed.map(f => f.name + ': ' + text(f.cause)) });
}
/** The original texts behind a message, for the log; nothing when the message already is the original. */
const details = error => error?.details || (plain(error) === text(error) ? [] : [text(error)]);
module.exports = { reason, plain, batchError, details };
