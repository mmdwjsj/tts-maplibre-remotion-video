/**
 * Kanit 字体加载（Remotion 渲染端）—— 2026-12-01。
 *
 * 标题三行要用 Kanit Bold(700) / ExtraBold(800)。两个 TTF 放在 `public/fonts/`，
 * 通过 `staticFile` 交给 Remotion 打包；这里用官方推荐的 `delayRender` +
 * `FontFace.load()` 组合，保证**字体真正就绪之后**才开始截帧，避免 MP4 里
 * 第一帧掉回系统字体（网页预览页则用 CSS @font-face 引同一份文件）。
 *
 * 只在 Remotion bundle 内被 import；web-server 直接跑 Node 时不会加载本模块，
 * 所以 `staticFile` / `document` 不会在服务端触发。
 */
import {continueRender, delayRender, staticFile} from 'remotion';

export const KANIT_FONT_FAMILY = 'Kanit';

const FACES = [
  {weight: '700', file: 'fonts/Kanit-Bold.ttf'},
  {weight: '800', file: 'fonts/Kanit-ExtraBold.ttf'},
] as const;

let started = false;

/** 幂等：多次 import / 多次渲染只加载一次。 */
export const ensureKanitFonts = (): void => {
  if (started) return;
  if (typeof document === 'undefined' || typeof FontFace === 'undefined') return;
  started = true;

  const handle = delayRender('Loading Kanit fonts');
  Promise.all(
    FACES.map(({weight, file}) =>
      new FontFace(
        KANIT_FONT_FAMILY,
        `url(${staticFile(file)}) format('truetype')`,
        {weight, style: 'normal'},
      ).load(),
    ),
  )
    .then((faces) => {
      // 部分 TS 版本的 lib.dom 没把 `add` 列进 FontFaceSet，这里窄化一次类型；
      // 运行时的 document.fonts 始终实现它（FontFaceSet.add）。
      const fontSet = document.fonts as unknown as {
        add(face: FontFace): void;
      };
      faces.forEach((face) => fontSet.add(face));
      continueRender(handle);
    })
    .catch((error) => {
      // 字体缺失不应让整条视频渲染失败：降级到系统字体，仍继续出片。
      console.error('[font] Kanit 加载失败，降级到系统字体：', error);
      continueRender(handle);
    });
};

// 不再 import 即触发：智能标签开关关闭时绝不能注册 @font-face，否则标题
// 会从系统回退字体变成真正的 Kanit，默认成片画面就变了。改由渲染端在
// 「smartLabels 打开」时显式调用 ensureKanitFonts()（幂等、一次加载）。
