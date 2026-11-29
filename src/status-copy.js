/**
 * 蕾米埃尔-flavored status copy — playful, theatrical, a little mysterious.
 */

const COPY = Object.freeze({
  idle: [
    '好戏还没开场，有任务记得叫我哦~',
    '现在没有任务，我先理理羽毛~',
    '暂时没有任务呢，亲爱的共犯~',
  ],
  preparing: [
    '新任务来了，先看看这次的谜题~',
    '让我看看，这次又是什么有趣的谜题？',
    '任务清单整理中，好戏这就开场~',
  ],
  thinking: [
    '正在思考下一步，别眨眼哦~',
    '让我想想，最优解藏在哪儿呢~',
    '思路整理中，稍等片刻~',
  ],
  streaming: [
    '答案正在揭晓，别眨眼哦~',
    '内容正在写出来呢，马上就好~',
    '这句话马上就好，别走开哦~',
  ],
  searching: [
    '让我翻翻，线索藏在哪儿呢~',
    '正在项目里搜集线索哦~',
    '相关文件？我这就去瞧瞧~',
  ],
  editing: [
    '正在修改这部分，看好了哦~',
    '改动正在写入，精彩部分来了~',
    '正在调整实现，细节也不能放过呢~',
  ],
  testing: [
    '正在检查结果，真相马上揭晓~',
    '正在跑测试，看看有没有破绽哦~',
    '正在验证改动，可不能露出破绽呢~',
  ],
  commanding: [
    '命令正在执行，看好了哦~',
    '正在让项目跑起来，开场吧~',
    '让我看看，这条命令表现如何~',
  ],
  working: [
    '正在继续处理任务，稍安勿躁~',
    '这一步正在进行中，节奏正好呢~',
    '我可还在认真干活哦~',
  ],
  result: [
    '正在整理结果，好戏要有好收尾~',
    '这一步处理好了，下一场继续~',
    '下一步怎么做？我已经有想法了~',
  ],
  waiting: [
    '需要你确认一下，别让我等太久呢~',
    '这里要等你点头，才能继续哦~',
    '轮到你决定啦，亲爱的共犯~',
  ],
  ask: [
    '问答游戏时间：有个问题想问你~',
    '先回答我一个问题，好不好？',
    '这个问题，只有你能给我答案呢~',
  ],
  success: [
    '这一幕完美落幕，干得漂亮~',
    '任务完成啦，亲爱的共犯~',
    '好戏收场，结果还满意吗？',
  ],
  toolError: [
    '哎呀，这一步好像没跑通呢~',
    '遇到点小插曲，我正在看着呢~',
    '这里卡了一下，谜底还没揭开哦~',
  ],
  error: [
    '任务遇到问题了，回来看看吧~',
    '这出戏出了点状况，需要你呢~',
    '这次没能顺利跑完，要一起查查吗？',
  ],
  refused: [
    '内容被拒答了，问答游戏到此为止呢~',
    '这次被挡回来了，共犯，换支舞吧~',
    '很可惜，这次被拒答了呢，共犯~',
  ],
  stopped: [
    '任务先停在这里，幕布暂时落下啦~',
    '这次就演到这儿，随时能继续哦~',
  ],
  limit: [
    '内容有点多，到上限啦~',
    '输出到上限了，余下的故事下次再讲~',
  ],
})

function seedNumber(seed) {
  const number = Number(seed)
  if (Number.isFinite(number)) return Math.abs(Math.trunc(number))
  return [...String(seed ?? '')].reduce((total, character) => total + character.codePointAt(0), 0)
}

export function statusCopy(group, seed = 0) {
  const variants = COPY[group] ?? COPY.working
  return variants[seedNumber(seed) % variants.length]
}

export function activityCopy(activity, seed = 0) {
  return statusCopy({
    searching: 'searching',
    editing: 'editing',
    testing: 'testing',
    commanding: 'commanding',
  }[activity] ?? 'working', seed)
}

export function activityStage(activity) {
  return {
    searching: '查找阶段',
    editing: '实现阶段',
    testing: '验证阶段',
    commanding: '执行阶段',
  }[activity] ?? '处理阶段'
}

export function taskCopy(task) {
  const value = String(task ?? '').trim().replace(/[。！？.!?]+$/u, '')
  if (!value) return statusCopy('working')
  if (/^(正在|继续)/u.test(value)) {
    return `${value}呢`
  }
  if (/^(准备|检查|验证|修改|修复|测试|构建|整理|分析|梳理|查找|搜索|读取|实现)/u.test(value)) {
    return `正在${value}呢`
  }
  return `正在处理「${value}」呢`
}

export { COPY as statusCopyLibrary }
