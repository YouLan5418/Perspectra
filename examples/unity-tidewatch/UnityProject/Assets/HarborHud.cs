using System;
using System.Collections.Generic;
using UnityEngine;
using static Tidewatch.Blocks;

namespace Tidewatch
{
    public sealed partial class TidewatchGame
    {
        Font font;
        GUIStyle label, field;
        float scale = 1, vw, vh;
        static readonly Color Ink = Tint(0x15313c), Paper = Tint(0xfff8e8), Mint = Tint(0x8be2cc);
        static readonly Color Dim = Tint(0xc0d5d2), Amber = Tint(0xffcd71), Dark = Tint(0x122b36, .92f);
        static readonly Color Thin = Tint(0xfffbec, .2f);
        static readonly Color Shadow = Tint(0x112333, .18f);
        readonly List<(Rect rect, Site site)> pins = new List<(Rect, Site)>();
        readonly List<Rect> occupied = new List<Rect>();
        static string Clip(string s, int n) => s.Length > n ? s.Substring(0, n - 1) + "…" : s;
        static string Clock(float time)
        {
            int m = 360 + Mathf.FloorToInt((time % 132) * 720 / 99);
            return (m / 60).ToString("00") + ":" + (m % 60).ToString("00");
        }
        static void Fill(Rect r, Color c, float radius = 0)
        {
            GUI.DrawTexture(r, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, c, 0, radius);
        }
        static void Panel(Rect r, Color c, float radius = 13)
        {
            Fill(new Rect(r.x, r.y + 3, r.width, r.height), Shadow, radius);
            Fill(r, c, radius);
        }
        static void Dot(float x, float y, float r, Color color)
        {
            Fill(new Rect(x - r, y - r, r * 2, r * 2), color, r);
        }
        static void Line(Vector2 a, Vector2 b, float width, Color c)
        {
            var old = GUI.matrix;
            GUIUtility.RotateAroundPivot(Mathf.Atan2(b.y - a.y, b.x - a.x) * Mathf.Rad2Deg, a);
            Fill(new Rect(a.x, a.y - width * .5f, Vector2.Distance(a, b), width), c);
            GUI.matrix = old;
        }
        void Text(Rect r, string s, int size, Color c, bool bold = false, TextAnchor align = TextAnchor.MiddleLeft, bool wrap = false)
        {
            label.font = font;
            label.fontStyle = bold ? FontStyle.Bold : FontStyle.Normal;
            label.alignment = align;
            label.fontSize = size;
            label.wordWrap = wrap;
            label.normal.textColor = c;
            GUI.Label(r, s, label);
        }
        void Middle(Rect r, string s, int size, Color c, bool bold = false)
        {
            Text(r, s, size, c, bold, TextAnchor.MiddleCenter);
        }
        void Key(float x, float y, string key, float w = 25)
        {
            Fill(new Rect(x, y, w, 24), Tint(0xf5edd6, .15f), 6);
            Middle(new Rect(x, y - 1, w, 25), key, 14, Paper, true);
        }
        bool Button(Rect rect, string s, Color background, Color text, int size = 15)
        {
            bool hover = rect.Contains(Event.current.mousePosition);
            Fill(rect, hover ? Color.Lerp(background, Paper, .15f) : background, 8);
            Middle(rect, s, size, text, true);
            return GUI.Button(rect, GUIContent.none, GUIStyle.none);
        }
        Vector3 ScreenPoint(Vector3 p)
        {
            Vector3 s = cam.WorldToScreenPoint(p);
            return new Vector3(s.x / scale, (Screen.height - s.y) / scale, s.z);
        }
        bool OverUI()
        {
            var p = new Vector2(Input.mousePosition.x / scale, (Screen.height - Input.mousePosition.y) / scale);
            if (p.y < 106 && (p.x < 280 || p.x > vw - 215 || Mathf.Abs(p.x - vw / 2) < 266))
                return true;
            if (p.y > vh - 68 || journal && p.x < 472 || !journal &&
              ((p.x < 391 && p.y > vh - 183) || (p.x > vw - 273 && p.y > vh - 127) || (Mathf.Abs(p.x - vw * .5f) < 224 && p.y > vh - 151)))
                return true;
            foreach (var pair in pins)
            {
                if (pair.rect.Contains(p))
                {
                    Send("walk", pair.site.x, pair.site.z);
                    return true;
                }
            }
            return false;
        }
        void OnGUI()
        {
            if (Event.current.type == EventType.Repaint)
                repaintCount++;
            if (label == null)
            {
                // Windows exposes weights through the family. Asking for a
                // separate "Bold" family makes IMGUI reuse the prior text mesh.
                font = Font.CreateDynamicFontFromOSFont(new[] { "Microsoft YaHei UI", "Microsoft YaHei", "DengXian" }, 19);
                label = new GUIStyle(GUI.skin.label) { richText = false, clipping = TextClipping.Clip, padding = new RectOffset(0, 0, 0, 0) };
                field = new GUIStyle(GUI.skin.textField) { font = font, fontSize = 18, alignment = TextAnchor.MiddleLeft, richText = false, padding = new RectOffset(10, 10, 6, 6) };
                field.normal.textColor = field.focused.textColor = Ink;
                field.normal.background = field.focused.background = field.hover.background = Texture2D.whiteTexture;
            }
            scale = Mathf.Max(.55f, Mathf.Min(Screen.width / 1360f, Screen.height / 795f));
            vw = Screen.width / scale;
            vh = Screen.height / scale;
            GUI.matrix = Matrix4x4.Scale(new Vector3(scale, scale, 1));
            GUI.depth = -10;
            if (failed != null || f == null)
            {
                Fill(new Rect(0, 0, vw, vh), Ink);
                Dot(vw * .5f, vh * .45f - 86, 21, Amber);
                Fill(new Rect(vw * .5f - 38, vh * .45f - 82, 76, 3), Mint);
                Fill(new Rect(vw * .5f - 25, vh * .45f - 73, 50, 3), Mint);
                Middle(new Rect(0, vh * .45f - 31, vw, 58), "潮 灯 港", 38, Paper, true);
                Middle(new Rect(0, vh * .45f + 30, vw, 35), "T I D E W A T C H", 16, Mint);
                Middle(new Rect(0, vh * .45f + 103, vw, 41), failed ?? "正在准备今天的港口…", 17, Paper);
                if (failed != null && Button(new Rect(vw / 2 - 69, vh * .45f + 165, 138, 40), "退出", Amber, Ink))
                    Application.Quit();
                return;
            }
            WorldLabels();
            Header();
            Footer();
            if (journal)
                Journal();
            if (talking != null)
                Dialogue();
            else if (f.speed == 0)
                Menu();
        }
        void Header()
        {
            var r = new Rect(24, 22, 237, 76);
            Panel(r, Dark, 17);
            float cx = 61, cy = 60;
            if (f.tide > 89)
            {
                Dot(cx, cy, 16, Paper);
                Dot(cx + 6, cy - 5, 13, Ink);
            }
            else
            {
                for (int i = 0; i < 8; i++)
                {
                    float angle = i * 45 * Mathf.Deg2Rad;
                    var dir = new Vector2(Mathf.Cos(angle), Mathf.Sin(angle));
                    var c = new Vector2(cx, cy);
                    Line(c + dir * 15, c + dir * 20, 2.5f, Amber);
                }
                Dot(cx, cy, 11, Amber);
            }
            Text(new Rect(96, 29, 137, 31), "潮灯港", 21, Paper, true);
            Text(new Rect(96, 61, 143, 24), "第 " + f.day + " 天   " + Clock(f.tide), 16, Dim);
            Fill(new Rect(187, 37, 57, 23), Tint(0x345159), 8);
            Middle(new Rect(187, 37, 57, 23), f.day % 2 == 0 ? "有 风" : "晴 朗", 12, Paper, true);

            float x = vw * .5f - 230;
            Panel(new Rect(x, 24, 460, 58), Dark, 17);
            DrawBoat(x + 29, 51, Amber);
            Text(new Rect(x + 55, 28, 135, 40), f.tide >= map.sailing ? (f.docked ? "晚船靠岸" : "错过晚船") : "晚船  18:00", 18, Paper, true);
            Fill(new Rect(x + 56, 66, 112, 4), Thin, 2);
            Fill(new Rect(x + 56, 66, Mathf.Clamp01(f.tide / map.sailing) * 112, 4), Amber, 2);
            Fill(new Rect(x + 191, 39, 1, 28), Thin);
            Dot(x + 215, 53, 6, f.lit ? Mint : Amber);
            Text(new Rect(x + 230, 33, 99, 39), f.lit ? "航灯已亮" : "航灯未亮", 16, Paper, true);
            Fill(new Rect(x + 320, 39, 1, 28), Thin);
            Dot(x + 344, 54, 7, Tint(0xff9644));
            Line(new Vector2(x + 344, 48), new Vector2(x + 350, 44), 3, Mint);
            Text(new Rect(x + 357, 33, 100, 39), "香橘 " + f.cargo + " / 2", 16, Paper, true);
            string headline = f.time < 5 ? "航灯亮起，晚船才会靠岸" : f.toast;
            if (!string.IsNullOrEmpty(headline))
            {
                float w = Mathf.Max(280, 38 + headline.Length * 18);
                Panel(new Rect(vw / 2 - w / 2, 97, w, 42), Paper);
                Middle(new Rect(vw / 2 - w / 2, 97, w, 42), headline, 17, Ink, true);
            }
            Panel(new Rect(vw - 201, 23, 177, 50), Dark, 13);
            if (Button(new Rect(vw - 193, 31, 56, 34), f.speed + "×", f.speed == 3 ? Amber : Tint(0x315059), f.speed == 3 ? Ink : Paper) && f.speed > 0)
                Send("speed", f.speed == 1 ? 3 : 1);
            if (Button(new Rect(vw - 132, 31, 57, 34), overview ? "跟随" : "全岛", Tint(0x315059), Paper))
            {
                overview = !overview;
                listening = null;
            }
            if (Button(new Rect(vw - 70, 31, 38, 34), f.speed == 0 ? "▶" : "Ⅱ", Tint(0x315059), Paper))
                Pause();
        }
        void DrawBoat(float x, float y, Color c)
        {
            Fill(new Rect(x - 13, y + 2, 26, 5), c, 2);
            Fill(new Rect(x - 10, y + 6, 20, 4), c, 2);
            Fill(new Rect(x - 7, y - 4, 14, 6), c, 1);
            Fill(new Rect(x - 3, y - 10, 6, 7), c, 1);
            Fill(new Rect(x - 14, y + 13, 28, 2), Mint, 1);
        }
        void WorldLabels()
        {
            occupied.Clear();
            pins.Clear();
            if (f.time < 5 || !string.IsNullOrEmpty(f.toast))
                occupied.Add(new Rect(vw * .5f - 225, 88, 450, 61));
            var playerHead = ScreenPoint(actors["player"].root.position + Vector3.up * 2.03f);
            // Speech gets priority over the labels behind it.
            for (int pass = 0; pass < 2; pass++)
                foreach (var p in f.bodies)
                {
                    if (listening != null && p.id != listening && p.id != "player")
                        continue;
                    bool speech = !string.IsNullOrEmpty(p.speech);
                    if ((pass == 0) != speech || (p.id == "player" && !speech))
                        continue;
                    Vector3 screen = ScreenPoint(actors[p.id].root.position + Vector3.up * 2.37f);
                    if (screen.z < 0 || screen.x < 4 || screen.x > vw - 4 || screen.y > vh - 36)
                        continue;
                    string task = p.thinking ? "正在想…" : p.task;
                    bool compact = overview && !speech;
                    bool active = p.id == f.focus;
                    float w = compact ? 78 : Mathf.Max(94, 67 + task.Length * 14);
                    float h = compact ? 29 : 35;
                    int lines = 0;
                    if (speech)
                    {
                        w = Mathf.Clamp(p.speech.Length * 17 + 36, 182, 326);
                        label.wordWrap = true;
                        label.font = font;
                        label.fontStyle = FontStyle.Normal;
                        label.fontSize = 17;
                        lines = Mathf.CeilToInt(label.CalcHeight(new GUIContent(p.speech), w - 28));
                        h = 48 + lines;
                    }
                    Rect r = new Rect(Mathf.Clamp(screen.x - w * .5f, 13, vw - w - 13), screen.y - h - 5, w, h);
                    if (r.y < 89)
                        r.y = 89;
                    if (p.id != "player" && Mathf.Abs(screen.x - playerHead.x) < w * .5f + 24 && r.yMax > playerHead.y && r.y < playerHead.y + 94)
                        r.y = playerHead.y - h - 10;
                    for (int i = 0; i < 3; i++)
                    {
                        int j = occupied.FindIndex(o => o.Overlaps(r));
                        if (j < 0)
                            break;
                        r.y = occupied[j].y - h - 5;
                    }
                    if (r.y < 83)
                    {
                        if (!speech)
                            continue;
                        r.y = 150;
                    }
                    occupied.Add(r);
                    Panel(r, speech ? Paper : Dark, speech ? 14 : 10);
                    float ax = r.x + 14, ay = r.y + 17;
                    Dot(ax, compact ? ay - 2 : ay, 4.5f, Tint(Walker.Accent(p.id)));
                    Text(new Rect(r.x + 24, r.y, 50, compact ? 29 : 34), p.id == "player" ? "你" : p.name, 15, speech ? Ink : Paper, true);
                    if (speech)
                    {
                        float tail = Mathf.Clamp(screen.x, r.x + 24, r.xMax - 24);
                        Dot(tail, r.yMax - 1, 6, Paper);
                        Text(new Rect(r.x + 14, r.y + 33, w - 28, lines + 5), p.speech, 17, Ink, false, TextAnchor.UpperLeft, true);
                    }
                    else if (!compact)
                    {
                        Text(new Rect(r.x + 61, r.y, w - 64, 34), task, 13, active ? Amber : Dim);
                    }
                }
            foreach (var site in map.places)
            {
                if (listening != null)
                    break;
                var s = ScreenPoint(site.Point);
                if (s.z <= 0 || s.x < 52 || s.x > vw - 52 || s.y < 84 || s.y > vh - 104)
                    continue;
                bool here = f.station == site.name;
                if (!overview && here)
                    continue;
                float w = site.name.Length * 14 + 30;
                var r = new Rect(s.x - w * .5f, s.y + 13, w, 27);
                if (occupied.Exists(q => q.Overlaps(r)) || (r.x < 390 && r.yMax > vh - 184) || (r.xMax > vw - 273 && r.yMax > vh - 128))
                    continue;
                pins.Add((r, site));
                Fill(r, here ? Amber : Tint(0xfff9e5, .89f), 9);
                Middle(r, site.name, 14, Ink, true);
            }
        }
        void Footer()
        {
            if (journal || f.speed == 0 || talking != null)
                return;
            var player = f.Player;
            int count = Math.Min(3, f.log.Length);
            if (count > 0)
            {
                float top = vh - 82 - count * 28;
                Panel(new Rect(24, top - 11, 364, 23 + count * 28), Tint(0x172f37, .83f), 13);
                for (int k = 0; k < count; k++)
                {
                    var e = f.log[f.log.Length - count + k];
                    float y = top + k * 28;
                    Text(new Rect(39, y, 52, 24), Clock(e.time), 13, Dim);
                    string line = e.kind == "say" ? e.name + "  " + e.text : e.text;
                    Text(new Rect(96, y, 280, 25), Clip(line, 18), 15, k == count - 1 ? Paper : Dim, k == count - 1);
                }
            }
            Panel(new Rect(24, vh - 57, 364, 39), Dark, 11);
            string linkState = f.model == "live" ? (f.automatic >= f.limit ? "仅交谈时调用模型" : f.failed > 0 ? "模型有未完成的请求" : "Gemini 3.8 Flash") : "离线生活";
            Dot(43, vh - 37, 4, f.failed > 0 ? Amber : Mint);
            Text(new Rect(56, vh - 55, 220, 34), linkState, 14, Dim);
            if (Button(new Rect(281, vh - 53, 101, 31), "J   港口手记", Tint(0x35535c), Paper, 14))
                journal = true;

            float cx = vw / 2;
            bool carry = !string.IsNullOrEmpty(player.item);
            string info = carry ? player.item + "  →  " + (player.item == "灯芯匣" ? "海岬灯塔" : "落潮码头") : "";
            if (!string.IsNullOrEmpty(f.hint))
                info = f.hint;
            float next = vh - (string.IsNullOrEmpty(info) ? 18 : 61);
            if (!string.IsNullOrEmpty(f.focus))
            {
                var person = f.Find(f.focus);
                float w = carry ? 376 : 240;
                next -= 51;
                Panel(new Rect(cx - w / 2, next, w, 51), Dark);
                Text(new Rect(cx - w / 2 + 18, next + 4, 75, 42), person.name, 18, Paper, true);
                if (Button(new Rect(cx - w / 2 + 84, next + 8, 144, 35), "F    聊一聊", Amber, Ink, 16))
                    StartChat(f.focus);
                if (carry && Button(new Rect(cx + 51, next + 8, 126, 35), "G  递交" + player.item, Tint(0x345b58), Mint, 15))
                    Send("give", target: f.focus);
                next -= 6;
            }
            if (!string.IsNullOrEmpty(f.station))
            {
                float w = Mathf.Max(310, 182 + f.action.Length * 17);
                next -= 45;
                Panel(new Rect(cx - w / 2, next, w, 45), Dark);
                Text(new Rect(cx - w / 2 + 16, next + 3, 99, 38), f.station, 16, Paper, true);
                if (Button(new Rect(cx - w / 2 + 105, next + 6, w - 114, 33), "E   " + f.action, Tint(0x345158), Mint))
                    Send("use");
            }
            if (!string.IsNullOrEmpty(info))
            {
                float w = Mathf.Max(245, info.Length * 17 + 42);
                Panel(new Rect(cx - w / 2, vh - 53, w, 35), Amber);
                Middle(new Rect(cx - w / 2, vh - 53, w, 35), info, 16, Ink, true);
            }
            float right = vw - 272;
            Panel(new Rect(right, vh - 125, 248, 106), Dark, 15);
            Key(right + 12, vh - 113, "WASD", 57);
            Text(new Rect(right + 80, vh - 115, 48, 27), "移动", 14, Paper);
            Key(right + 128, vh - 113, "右键", 44);
            Text(new Rect(right + 184, vh - 115, 60, 27), "环视", 14, Paper);
            Key(right + 12, vh - 84, "TAB", 57);
            Text(new Rect(right + 80, vh - 86, 48, 27), "全岛", 14, Paper);
            Key(right + 128, vh - 84, "R", 44);
            Text(new Rect(right + 184, vh - 86, 60, 27), f.whistle > 0 ? f.whistle + " 秒" : "吹哨", 14, Paper);
            Key(right + 12, vh - 55, "空格", 57);
            Text(new Rect(right + 80, vh - 57, 48, 27), "变速", 14, Paper);
            Key(right + 128, vh - 55, "ESC", 44);
            Text(new Rect(right + 184, vh - 57, 60, 27), "菜单", 14, Paper);
        }
        void Journal()
        {
            float top = 115, bottom = vh - 28;
            Panel(new Rect(23, top, 441, bottom - top), Tint(0x102a36, .97f), 17);
            Text(new Rect(45, top + 13, 200, 35), "港口手记", 23, Paper, true);
            if (Button(new Rect(374, top + 16, 67, 31), "关闭  J", Tint(0x33535e), Paper, 13))
                journal = false;
            Text(new Rect(45, top + 55, 398, 26), $"靠岸 {f.ships} 班     错过 {f.missed} 班     已运走 {f.shipped} 筐香橘", 16, Amber, true);
            Fill(new Rect(45, top + 92, 395, 1), Thin);
            float y = bottom - 157;
            for (int i = f.log.Length - 1; i >= 0; i--)
            {
                Entry e = f.log[i];
                string s = e.kind == "say" ? e.name + "   " + e.text : e.text;
                label.font = font;
                label.fontStyle = FontStyle.Normal;
                label.fontSize = 16;
                label.wordWrap = true;
                float h = Mathf.Max(28, label.CalcHeight(new GUIContent(s), 324) + 10);
                if (y - h < top + 103)
                    break;
                y -= h;
                Text(new Rect(45, y, 53, 23), Clock(e.time), 14, Mint);
                Text(new Rect(103, y, 332, h), s, 16, Paper, false, TextAnchor.UpperLeft, true);
            }
            Fill(new Rect(45, bottom - 143, 395, 1), Thin);
            Text(new Rect(45, bottom - 131, 391, 26), "Perspectra   /   " + (f.model == "live" ? "Gemini 3.8 Flash" : "离线生活"), 16, Mint, true);
            Text(new Rect(45, bottom - 103, 393, 26), $"习惯执行 {f.habits}     注意力唤醒 {f.attention}     主动相遇 {f.meetings}", 15, Paper);
            Text(new Rect(45, bottom - 77, 393, 26), $"请求 {f.calls}    自主 {f.automatic}/{f.limit}    采纳 {f.applied}    过期 {f.discarded}", 15, Paper);
            Text(new Rect(45, bottom - 50, 393, 26), $"失败 {f.failed}    取消 {f.cancelled}    上次 {f.latency} ms    交接 {f.exchanges}", 15, Dim);
        }
        void Dialogue()
        {
            Event ev = Event.current;
            if (ev.type == EventType.KeyDown && !openingChat)
            {
                if (ev.keyCode == KeyCode.Escape)
                {
                    ev.Use();
                    EndChat(false);
                    return;
                }
                if ((ev.keyCode == KeyCode.Return || ev.keyCode == KeyCode.KeypadEnter) && string.IsNullOrEmpty(Input.compositionString))
                {
                    ev.Use();
                    EndChat(true);
                    return;
                }
            }
            float x = vw / 2 - 343, y = vh - 141;
            Panel(new Rect(x, y, 686, 118), Dark, 17);
            Text(new Rect(x + 19, y + 8, 423, 39), "对 " + f.Find(talking).name + " 说", 18, Paper, true);
            Text(new Rect(x + 358, y + 11, 309, 32), "仅对方听见    ·    Esc 取消", 14, Dim, false, TextAnchor.MiddleRight);
            GUI.SetNextControlName("talk");
            draft = GUI.TextField(new Rect(x + 18, y + 54, 536, 44), draft, 146, field);
            GUI.FocusControl("talk");
            Input.compositionCursorPos = new Vector2((x + 27) * scale, (y + 98) * scale);
            if (ev.type == EventType.Repaint)
                openingChat = false;
            if (Button(new Rect(x + 565, y + 54, 103, 44), "说  出", Amber, Ink, 17))
                EndChat(true);
        }
        void Menu()
        {
            Fill(new Rect(0, 0, vw, vh), Tint(0x0c202c, .49f));
            float x = vw / 2 - 249, y = vh / 2 - 238;
            Panel(new Rect(x, y, 498, 476), Dark, 22);
            Text(new Rect(x + 31, y + 24, 350, 45), "潮灯港  /  已暂停", 25, Paper, true);
            Text(new Rect(x + 31, y + 80, 431, 79), "傍晚六点，晚船只靠有灯的码头。工坊有一只灯芯匣，橘园有两筐香橘。你可以帮忙、带走东西，或等居民自己想办法。", 17, Amber, false, TextAnchor.UpperLeft, true);
            string[] guide = { "WASD  /  单击地面移动     Shift 奔跑", "右键拖动环视    滚轮缩放    Home 回正", "E 在地点互动    R 吹哨    F 与近处居民交谈", "G 递交手中物品    J 日志    Tab 全岛视角", "空格 1× / 3×    P 暂停    M 声音" };
            for (int i = 0; i < guide.Length; i++)
                Text(new Rect(x + 31, y + 167 + i * 32, 443, 30), guide[i], 16, Paper);
            Text(new Rect(x + 31, y + 339, 440, 44), "本局独立运行，关闭游戏后重开会从第一天开始。", 14, Dim);
            if (Button(new Rect(x + 31, y + 399, 178, 48), "退出游戏", Tint(0x35535c), Paper, 17))
                Application.Quit();
            if (Button(new Rect(x + 221, y + 399, 246, 48), "继续散步", Amber, Ink, 17))
                Pause();
        }
    }
}
