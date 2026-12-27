// Presentation fixtures for checking layout and camera returns in a disconnected demo.
// No model instructions, world data, saves, or agent scheduling live here.
export function sample(spot, place, keepsake, weather) {
  const { id, text } = spot
  const detail = (name, ...lines) => ({ name, lines })
  const person = (lines, choices) => ({ name: text, portrait: id, lines, choices })
  const lemon = keepsake === '香柠',
    soda = keepsake === '香柠苏打',
    flower = keepsake === '干花书签'
  switch (id) {
    case 'abu':
      if (flower)
        return person(
          ['咦，你带回来一朵花。等一下，阿布知道该把它放在哪一页！'],
          [
            ['放进海边的合照里。', '这下照片里也有夏天的味道了。'],
            ['先让我再看一会儿。', '那就坐到窗边吧。阿布把最软的那个垫子留给你。'],
          ],
        )
      return place === 'lane'
        ? person(
            [
              weather === 'rain'
                ? '快到屋檐底下来！阿布的耳朵都快接满一杯雨水了。'
                : '嘘，你闻到了吗？刚才有一阵风，把院子里那棵香柠树的味道吹过来了。',
            ],
            [
              ['陪我去摘一颗吧。', '看左边，树下的小木箱里有刚摘的。拿到家庭餐厅，可以调一杯冰苏打！'],
              ['今天想去听排练。', '顺着这条路往右走，经过绿屋顶的餐厅，再过一座桥。红窗帘后面就是啦。'],
            ],
          )
        : person(
            ['我刚翻到一张旧照片。你猜，那天是谁把半个脑袋挡在了镜头前面？'],
            [
              ['耳朵露出来了，阿布。', '……早知道就不问了。那张放在茶几的相册里，不许偷偷笑哦。'],
              ['我们再拍一张吧。', '那我站在你旁边。这次一定把后面的海也拍进去。'],
            ],
          )
    case 'chisa':
      return person(
        [
          soda
            ? '杯盖压紧了吗？从这里走到排练室，刚好够冰块融掉一点。'
            : lemon
              ? '这颗香柠是从家门口带来的吧？切开之前，在桌面上轻轻滚两圈。'
              : '窗边还有座位。刚才端过去的蛋糕，草莓差点顺着奶油滑到桌上。',
        ],
        [
          [
            soda ? '排练室怎么走？' : '想带一杯喝的去排练室。',
            soda
              ? '出门往右，过了木桥，找屋顶上有钟的那栋楼。'
              : '看吧台左边，橙黄色的那杯。把香柠挤进去，喝之前再搅。',
          ],
          ['我可以在这儿多坐一会儿吗？', '当然。靠窗那张桌子有点晃，把菜单垫在左边那条腿下面就好。'],
        ],
      )
    case 'summer':
      return person(
        [
          weather === 'rain'
            ? '你进来的时候听见了吗？窗台上的雨，跟谱架上的铅笔，正好一问一答。'
            : '进来吧。刚才你在门外停了一下，我还以为是窗帘又勾住了门把手。',
        ],
        [
          soda
            ? [
                '把香柠苏打递过去。',
                '谢谢。杯子碰到琴凳的这一下，比我想了半天的收尾还要轻。给，这枚书签是我在桥边捡的花做的。',
                '干花书签',
              ]
            : ['我可以坐在这儿听吗？', '当然。琴凳旁边有个空位，那里刚好能看见桥上的人。'],
          ['最近在练什么？', '在练怎么停下来。手已经离开琴键了，可屋子里还留着一点点声音。'],
        ],
      )
    case 'lemons':
      if (keepsake) return detail('香柠树下', '果箱里还有几颗熟透的香柠。指尖轻轻擦过，沾了一点清香。')
      return {
        ...detail('香柠树下', '从木箱里挑出一颗沉甸甸的香柠。顺着路往右走，家庭餐厅就在绿屋顶下面。'),
        take: '香柠',
      }
    case 'seat':
      return detail(
        '海边长椅',
        weather === 'rain'
          ? '椅面上攒着一层亮晶晶的雨。海那头的灯，一盏接一盏地亮了。'
          : '坐了一会儿。海风掀起衣角，远处的水面亮得像揉皱的银纸。',
      )
    case 'jetty':
      return detail('小栈桥', '脚下的木板被浪轻轻托起。回头看，橘红色的屋顶就在树丛后面。')
    case 'album':
      return detail(
        '茶几上的相册',
        flower
          ? '把干花书签夹进海边合照的那一页。花瓣刚好落在阿布耳朵旁边。'
          : '照片里，阿布的耳朵占了大半个画面。只在角落里，给海留了一点点蓝色。',
      )
    case 'radio':
      return detail('木壳收音机', '旋钮轻轻转了一格。刻度盘下压着一张旧纸条，写着「周六，记得去听夏空排练」。')
    case 'cake':
      return detail('窗边的草莓蛋糕', '奶油上有一道浅浅的红痕。那颗差点滚下来的草莓，被一小片白巧克力拦住了。')
    case 'drink':
      if (soda || flower)
        return detail(
          '取餐口',
          soda ? '手里已经有一杯了。杯壁上凝起细小的水珠。' : '空杯已经收走，柜台上留着一圈淡淡的水印。',
        )
      return {
        ...detail(
          '取餐口',
          lemon
            ? '挤进自己带来的香柠，杯底浮起一串小气泡。盖好杯盖，趁冰还没融，带给夏空吧。'
            : '拿起吧台上调好的香柠苏打。出了门往右走，过桥就是排练室。',
        ),
        take: '香柠苏打',
      }
    case 'case':
      return detail('琴盒上的便签', '「下次合奏前，记得把靠窗的椅子往前挪一点。」纸角画着一朵小花。')
    case 'piano':
      return detail('三角钢琴', '琴盖内侧倒映着窗外的树影。一束光刚好停在琴键上。')
    default:
      throw Error('未配置的展示点 ' + id)
  }
}
