/**
 * 视觉主题 —— B8「亮蓝海 + 白色陆地 + 10 档多色名次梯度」配色。
 *
 * 注意这是一套**浅色**主题：视频背景即「海」，未上榜府接近纯白，
 * 因此正文与角标用深墨绿 #203027，面板改为浅色半透明卡片。
 */
export const theme = {
  /* 海（= 视频背景 + 中央光晕） */
  background: '#2FA9E1',
  backgroundGlow: '#43B4E8',

  /* 陆地：未上榜府 + 府界。2026-12-01 府界由 #8C9BA5 调淡为 #C7D3DB，
     上榜府白色描边 / 当前讲解府橙色描边保持不变（它们本来就不深）。 */
  provinceBase: '#FFFFFF',
  provinceBorder: '#C7D3DB',

  /* 上榜府：10 档不同色相的名次梯度（方案 B「撞色盘」）。
     数组按名次排列：index 0 = 第 1 名，index 9 = 第 10 名。
     - 第 3~10 名的感知亮度严格由深到浅（约 98 → 210），名次越靠后越浅；
     - 第 1、2 名是用户指定的强调橙 #F56127 / #F5A927，比中段的紫/蓝档亮，
       刻意为冠亚军留出醒目的暖色，所以整条序列不要求逐档递减；
     - 10 档色相两两不同，靠色相 + 明度双重区分名次。
     兜底色 = 最浅一档（第 10 名），当前讲解府的高亮描边仍是橙色 accent。 */
  rankFill: ['#F56127', '#F5A927', '#7F4CE3', '#4D72E0', '#2795CD', '#25B0A5', '#2FCB63', '#E4A692', '#E1BE8E', '#E0D495'],
  /** 名次超出色阶长度时的兜底色（= 最浅一档，保证仍与其它档有区分）。 */
  rankFallbackFill: '#E0D495',
  /** 上榜府描边：白色细线，把相邻橙/绿府分开。 */
  provinceEdge: '#FFFFFF',

  /* 文字与强调色 */
  text: '#203027',
  /**
   * 排名读数专用墨色：2026-12-01 起由深墨绿改为深蓝 #123B67，与标题同色系。
   * 只作用于府上方读数（成片 ThailandMap + 预览 labelStyle.ink），
   * header / footer 等其它文字不受影响。白色 halo 描边仍保留，保证在
   * 彩色上榜府 / 白色陆地 / 蓝色海面上都可读。
   */
  readoutInk: '#123B67',
  mutedText: '#5E6E78',
  accent: '#E0661A',
  /** 强调色的文字版（在浅色面板上对比更足）。 */
  accentInk: '#C9520F',

  /**
   * 排名读数是府正上方的纯文字（默认三行，显示列可增删；2026-11-08 起
   * 不再有玻璃卡片），可读性
   * 由白色描边 halo 保证（见 `ThailandMap` 的 `HALO`），这里不再需要面板底色。
   */
};

export const animation = {
  fps: 30,
  introDuration: 2.4,
  defaultSegmentDuration: 3.2,
  highlightDuration: 0.55,
  labelDuration: 0.45,
  // 片尾一起展示全部读数的停留秒数（离线/Studio 兜底值；服务端按府数用
  // `finaleHoldSeconds` 计算，5 个府 = 4.5s，最多 8s）。
  finalHoldDuration: 4.5,
};
