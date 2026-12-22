// 抖音示例伴工室共用的小工具，位于房间目录的 resources/ 下。
// 规则顶部写 // @require ./resources/douyin-actions.js 就能引入。
// coffice 是伴工室注入给规则脚本的 API：
//   coffice.play({ muted: true })  开始播放（可指定静音）
//   coffice.pause()                暂停播放
//   coffice.setAutoContinue(false) 关闭/开启抖音自动连播按钮
//   coffice.context                 { room, group, phase, position, url }
function startDouyinPlayback(opts) {
  const merged = {};
  if (opts && opts.muted === true) merged.muted = true;
  return coffice.play(merged);
}

function stopDouyinPlayback() {
  return coffice.pause();
}
