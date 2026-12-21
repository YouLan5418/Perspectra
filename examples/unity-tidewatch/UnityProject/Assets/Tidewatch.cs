using System;
using System.Collections.Generic;
using UnityEngine;

namespace Tidewatch
{
    public sealed partial class TidewatchGame : MonoBehaviour
    {
        HarborLink link;
        Layout map;
        Frame f;
        Camera cam;
        Scenery scene;
        readonly Dictionary<string, Walker> actors = new Dictionary<string, Walker>();
        Transform destination, halo;
        string failed;
        string talking, draft = "";
        string listening;
        float listenUntil;
        bool overview, journal, openingChat, muted;
        float yaw, pitch = 40, zoom = 24.5f, clock, rate = 1;
        Vector3 focus;
        float lastSent;
        Vector2 lastAxis;
        bool lastRun;
        float resume = 1;
        readonly Plane ground = new Plane(Vector3.up, Vector3.zero);

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
        static void Mount()
        {
            new GameObject("潮灯港 · Tidewatch").AddComponent<TidewatchGame>();
        }
        void Start()
        {
            Application.runInBackground = true;
            Application.targetFrameRate = 60;
            QualitySettings.vSyncCount = 0;
            cam = Camera.main;
            if (cam == null)
                cam = Blocks.Pivot("Camera", transform, Vector3.zero).gameObject.AddComponent<Camera>();
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = Blocks.Tint(0x183d46);
            cam.farClipPlane = 165;
            cam.nearClipPlane = .15f;
            cam.fieldOfView = 40;
            if (cam.GetComponent<AudioListener>() == null)
                cam.gameObject.AddComponent<AudioListener>();
            bool offline = Array.IndexOf(Environment.GetCommandLineArgs(), "-offline") >= 0;
            InitTour();
            if (tourPath != null)
                Trace("Player ready");
            try
            {
                link = new HarborLink(offline);
            }
            catch (System.ComponentModel.Win32Exception e) { failed = "找不到本机 Node.js 24，请检查安装路径 (" + e.NativeErrorCode + ")"; }
            catch (System.IO.FileNotFoundException error) { failed = error.Message; }
        }
        void Enter()
        {
            map = JsonUtility.FromJson<Layout>(link.LayoutJson);
            scene = new Scenery(map, transform);
            foreach (var person in f.bodies)
                actors[person.id] = new Walker(person, transform);
            foreach (var p in map.places)
            {
                var marker = Blocks.Loop(transform, 0xffefb9, 1.38f, .058f, .89f);
                marker.localPosition = p.Point + Vector3.up * .085f;
            }
            destination = Blocks.Loop(transform, 0xfff3b5, .49f, .104f);
            halo = Blocks.Loop(transform, 0xffdb7c, .74f, .065f, .89f);
            clock = f.time;
            SetupSound();
            PositionCamera(1, true);
        }
        void Update()
        {
            if (tourPath != null && (failed != null || link?.Error != null))
            {
                Trace(failed ?? link.Error);
                Application.Quit(3);
                return;
            }
            if (link == null || failed != null)
            {
                if (Input.GetKeyDown(KeyCode.Escape))
                    Application.Quit();
                return;
            }
            if (link.Error != null)
            {
                failed = link.Error;
                return;
            }
            string data = link.Receive();
            if (data != null)
            {
                f = JsonUtility.FromJson<Frame>(data);
                if (scene == null)
                {
                    if (tourPath != null)
                        Trace("Received first frame");
                    Enter();
                }
                if (f.log == null)
                    f.log = Array.Empty<Entry>();
                OnSounds();
            }
            if (f == null)
            {
                if (Time.realtimeSinceStartup > 30)
                    failed = "本地世界启动超时，请检查游戏文件和 Node.js";
                return;
            }
            float dt = Mathf.Min(Time.unscaledDeltaTime, .1f);
            if (f.speed != 0)
                clock = Mathf.Min(clock + dt * f.speed, f.time + .09f);
            if (clock < f.time - .14f || f.speed == 0)
                clock = f.time;
            if (tourPath != null)
                Tour();
            else
                Controls();
            foreach (Person p in f.bodies)
                actors[p.id].Animate(p, dt, clock, f.speed);
            PositionCamera(dt, false);
            scene.Update(f, cam, clock);
            destination.gameObject.SetActive(f.hasPath);
            destination.position = new Vector3(f.tx, .104f, f.tz);
            destination.localScale = Vector3.one * (1 + .12f * Mathf.Sin(8 * clock));
            bool hasFocus = !string.IsNullOrEmpty(f.focus);
            halo.gameObject.SetActive(hasFocus);
            if (hasFocus)
                halo.position = actors[f.focus].root.position + Vector3.up * .113f;
            if (talking != null && !f.Find(talking).canTalk)
                EndChat(false);
        }
        void PositionCamera(float delta, bool immediate)
        {
            float eased = immediate ? 1 : 1 - Mathf.Exp(-delta * 8);
            float angle = overview ? 55 : pitch;
            float dist = overview ? Mathf.Max(51, 74f / cam.aspect) : zoom;
            var direction = Quaternion.Euler(0, yaw, 0) * Vector3.forward;
            Vector3 aim = overview ? new Vector3(0, 0, -1.8f) :
                actors["player"].root.position + Vector3.up * .95f + direction * (.095f * zoom);
            float heading = yaw;
            if (listening != null && talking == null && (f.Player.moving || f.Find(listening).moving ||
               Time.unscaledTime > listenUntil || f.focus != listening))
                listening = null;
            if (listening != null)
            {
                Vector3 a = actors["player"].root.position, b = actors[listening].root.position;
                Vector3 pair = b - a;
                heading = Mathf.Atan2(pair.x, pair.z) * Mathf.Rad2Deg - 90;
                if (Mathf.Abs(Mathf.DeltaAngle(heading, yaw)) > 90)
                    heading += 180;
                aim = (a + b) * .5f + Vector3.up * 1.31f;
                dist = 10.25f;
                angle = 25;
            }
            focus = Vector3.Lerp(focus, aim, eased);
            Quaternion look = Quaternion.Euler(angle, heading, 0);
            cam.transform.rotation = Quaternion.Slerp(cam.transform.rotation, look, eased);
            rate = Mathf.Lerp(rate, dist, eased);
            cam.transform.position = focus - cam.transform.forward * rate;
            scene.Cutaway(cam.transform.position, actors["player"].root.position + Vector3.up * 1.2f, delta);
        }
        void Send(string op, float x = 0, float z = 0, string target = "", string text = "", bool run = false)
        {
            link.Send(new InputMessage { op = op, x = x, z = z, target = target, text = text, run = run });
        }
        void Controls()
        {
            if (talking != null)
                return;
            if (Input.GetKeyDown(KeyCode.Escape))
            {
                if (journal)
                    journal = false;
                else
                    Pause();
                return;
            }
            if (Input.GetKeyDown(KeyCode.M))
            {
                muted = !muted;
                AudioListener.volume = muted ? 0 : 1;
            }
            if (Input.GetKeyDown(KeyCode.J))
                journal = !journal;
            if (Input.GetKeyDown(KeyCode.P))
                Pause();
            if (f.speed == 0)
                return;
            if (Input.GetKeyDown(KeyCode.Tab))
            {
                overview = !overview;
                listening = null;
            }
            if (Input.GetKeyDown(KeyCode.Space))
                Send("speed", f.speed == 1 ? 3 : 1);
            if (Input.GetKeyDown(KeyCode.Home))
            {
                yaw = 0;
                pitch = 40;
                zoom = 24.5f;
                overview = false;
                listening = null;
            }
            if (Input.GetMouseButton(1))
            {
                listening = null;
                yaw += Input.GetAxisRaw("Mouse X") * 3.5f;
                pitch = Mathf.Clamp(pitch - Input.GetAxisRaw("Mouse Y") * 2.4f, 24, 68);
            }
            float wheel = Input.mouseScrollDelta.y;
            if (wheel != 0)
            {
                overview = false;
                listening = null;
                zoom = Mathf.Clamp(zoom - wheel * 1.5f, 9, 39);
            }
            if (Input.GetKeyDown(KeyCode.E))
                Send("use");
            if (Input.GetKeyDown(KeyCode.R))
                Send("whistle");
            if (Input.GetKeyDown(KeyCode.G))
                Send("give", target: f.focus);
            if (Input.GetKeyDown(KeyCode.F) || Input.GetKeyDown(KeyCode.Return))
            {
                StartChat(f.focus);
                return;
            }
            Vector2 axes = new Vector2((Input.GetKey(KeyCode.D) || Input.GetKey(KeyCode.RightArrow) ? 1 : 0) - (Input.GetKey(KeyCode.A) || Input.GetKey(KeyCode.LeftArrow) ? 1 : 0),
                (Input.GetKey(KeyCode.W) || Input.GetKey(KeyCode.UpArrow) ? 1 : 0) - (Input.GetKey(KeyCode.S) || Input.GetKey(KeyCode.DownArrow) ? 1 : 0)).normalized;
            bool run = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);
            Vector3 v = Quaternion.Euler(0, yaw, 0) * new Vector3(axes.x, 0, axes.y);
            Vector2 axis = new Vector2(v.x, v.z);
            if (axis != lastAxis || run != lastRun || (axis != Vector2.zero && Time.realtimeSinceStartup - lastSent > .075f))
            {
                Send("steer", axis.x, axis.y, run: run);
                lastAxis = axis;
                lastRun = run;
                lastSent = Time.realtimeSinceStartup;
            }
            if (Input.GetMouseButtonDown(0) && !OverUI())
                WalkAtPointer();
        }
        void WalkAtPointer()
        {
            Vector3 mouse = Input.mousePosition;
            foreach (Person p in f.bodies)
            {
                if (p.id == "player")
                    continue;
                var screen = cam.WorldToScreenPoint(actors[p.id].root.position + Vector3.up);
                if (screen.z < 0 || Vector2.Distance(mouse, screen) > Mathf.Max(18, 670 / screen.z))
                    continue;
                if (p.canTalk)
                    StartChat(p.id);
                else
                    Send("approach", target: p.id);
                return;
            }
            foreach (var place in map.places)
            {
                var screen = cam.WorldToScreenPoint(place.Point);
                if (screen.z > 0 && Vector2.Distance(mouse, screen) < Mathf.Max(21, 1200 / screen.z))
                {
                    Send("walk", place.x, place.z);
                    return;
                }
            }
            Ray ray = cam.ScreenPointToRay(mouse);
            if (ground.Raycast(ray, out float d))
            {
                var p = ray.GetPoint(d);
                Send("walk", p.x, p.z);
            }
        }
        void Pause()
        {
            if (f.speed != 0)
                resume = f.speed;
            Send("speed", f.speed == 0 ? resume : 0);
        }
        void StartChat(string who)
        {
            if (string.IsNullOrEmpty(who))
            {
                Send("hail");
                return;
            }
            if (f.speed == 3)
                Send("speed", 1);
            lastAxis = Vector2.zero;
            Send("stop");
            Send("hail", target: who);
            listening = who;
            overview = false;
            journal = false;
            talking = who;
            draft = "";
            openingChat = true;
            Input.imeCompositionMode = IMECompositionMode.On;
        }
        void EndChat(bool publish)
        {
            if (publish && draft.Trim().Length > 0)
                Send("chat", target: talking, text: draft.Trim());
            else
                Send("bye", target: talking);
            if (!publish)
                listening = null;
            listenUntil = Time.unscaledTime + 16;
            talking = null;
            draft = "";
            Input.imeCompositionMode = IMECompositionMode.Auto;
            if (Event.current != null)
                GUIUtility.keyboardControl = 0;
        }
        void OnApplicationFocus(bool active)
        {
            if (!active && link != null && f != null)
            {
                Send("steer");
                lastAxis = Vector2.zero;
            }
        }
        void OnDestroy()
        {
            link?.Dispose();
            link = null;
        }
    }
}
