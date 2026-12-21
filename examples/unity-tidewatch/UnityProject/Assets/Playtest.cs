using System;
using System.IO;
using UnityEngine;

namespace Tidewatch
{
    // Optional local acceptance drive. It has the same player input and public
    // frame as the keyboard. It cannot set positions, ownership or model results.
    public sealed partial class TidewatchGame
    {
        string tourPath, tourMode;
        int stage;
        float deadline;
        float shotAt;
        int traceLast;
        int repaintCount;
        int lastBeforeChat;
        void InitTour()
        {
            tourMode = Environment.GetEnvironmentVariable("TIDEWATCH_TOUR");
            if (tourMode != "live" && tourMode != "observe" && tourMode != "hold" && tourMode != "help")
                return;
            string dest = Environment.GetEnvironmentVariable("TIDEWATCH_SHOTS");
            if (string.IsNullOrEmpty(dest) || !Path.IsPathRooted(dest))
                return;
            tourPath = dest;
            Directory.CreateDirectory(tourPath);
            deadline = Time.realtimeSinceStartup + 110;
            Application.targetFrameRate = 40;
            AudioListener.volume = 0;
        }
        void Trace(string line)
        {
            File.AppendAllText(Path.Combine(tourPath, "trace.txt"), line + Environment.NewLine);
        }
        void Snap(string name)
        {
            StartCoroutine(Capture(name));
            Trace(name + "  " + JsonUtility.ToJson(f));
            shotAt = Time.realtimeSinceStartup;
        }
        System.Collections.IEnumerator Capture(string name)
        {
            // A hidden Player may not own a swap chain. Bind the same camera
            // and HUD to a readable texture at the actual window resolution.
            RenderTexture capture = null;
            if (repaintCount == 0)
            {
                capture = RenderTexture.GetTemporary(Screen.width, Screen.height, 24, RenderTextureFormat.ARGB32, RenderTextureReadWrite.Default, 4);
                cam.targetTexture = capture;
                cam.Render();
            }
            yield return new WaitForEndOfFrame();
            var last = RenderTexture.active;
            if (capture != null)
                RenderTexture.active = capture;
            var pixels = new Texture2D(Screen.width, Screen.height, TextureFormat.RGB24, false);
            pixels.ReadPixels(new Rect(0, 0, Screen.width, Screen.height), 0, 0);
            pixels.Apply();
            RenderTexture.active = last;
            if (capture != null)
            {
                cam.targetTexture = null;
                RenderTexture.ReleaseTemporary(capture);
            }
            var data = pixels.EncodeToPNG();
            Trace("frame " + name + " / " + Screen.width + " x " + Screen.height + " / repaints " + repaintCount);
            File.WriteAllBytes(Path.Combine(tourPath, name + ".png"), data);
            Destroy(pixels);
        }
        void Tour()
        {
            if (Time.realtimeSinceStartup > deadline)
            {
                Trace("timeout stage " + stage);
                Application.Quit(2);
                return;
            }
            foreach (Entry e in f.log)
            {
                if (e.serial <= traceLast)
                    continue;
                traceLast = e.serial;
                Trace(e.time + " " + e.kind + " " + e.name + " " + e.text);
            }
            if (stage == 0 && f.time > .63f)
            {
                Snap("01-port");
                stage++;
                return;
            }
            if (Time.realtimeSinceStartup - shotAt < .52f)
                return;
            if (tourMode == "hold" || tourMode == "help")
            {
                switch (stage)
                {
                    case 1:
                        Send("steer", -1, 0, run: true);
                        stage++;
                        break;
                    case 2:
                        if (f.Player.x < -.65f)
                        {
                            Send("steer");
                            Send("walk", -12, 4);
                            stage++;
                        }
                        break;
                    case 3:
                        if (f.station == "木工坊" && !f.hasPath)
                        {
                            Send("use");
                            stage++;
                        }
                        break;
                    case 4:
                        if (f.Player.item == "灯芯匣")
                        {
                            Snap("02-wick");
                            stage++;
                        }
                        break;
                    case 5:
                        if (tourMode == "help")
                            Send("walk", 12, 6);
                        else
                        {
                            Send("walk", 1, 7.8f);
                            Send("speed", 3);
                            overview = true;
                        }
                        stage++;
                        break;
                    case 6:
                        if (tourMode == "help" && f.station == "海岬灯塔" && !f.hasPath)
                        {
                            Send("use");
                            stage++;
                        }
                        if (tourMode == "hold" && f.time > 27)
                        {
                            Snap("03-held");
                            stage = 12;
                        }
                        break;
                    case 7:
                        if (f.lit && f.Player.item == "")
                        {
                            Snap("03-lit");
                            Send("speed", 3);
                            stage = 12;
                        }
                        break;
                }
            }
            else
            {
                switch (stage)
                {
                    case 1:
                        if (f.meetings > 0 && (f.model == "offline" || f.spoken > 0 || f.failed > 0 || f.time > 18))
                        {
                            Snap("02-meet");
                            stage++;
                        }
                        break;
                    case 2:
                        if (tourMode == "live")
                        {
                            if (f.focus != "zhou")
                            {
                                Trace("Guide moved before chat");
                                stage = 5;
                                break;
                            }
                            StartChat("zhou");
                            draft = "阿舟，请带我去海岬灯塔，我跟在你后面。";
                            lastBeforeChat = traceLast;
                            shotAt = Time.realtimeSinceStartup;
                            stage++;
                        }
                        else
                            stage = 5;
                        break;
                    case 3:
                        Snap("03-talk");
                        stage++;
                        break;
                    case 4:
                        EndChat(true);
                        stage = 10;
                        break;
                    case 10:
                        if (Array.Exists(f.log, row => row.serial > lastBeforeChat && row.kind == "say" && row.who == "zhou"))
                        {
                            Snap("04-answer");
                            stage = 11;
                        }
                        else if (f.time > 39)
                        {
                            Trace("No committed reply to player");
                            stage = 5;
                        }
                        break;
                    case 11:
                        var guide = f.Find("zhou");
                        if (guide.moving)
                        {
                            Trace("After chat / " + guide.task);
                            if (guide.task.Contains("海岬灯塔"))
                            {
                                Send("walk", 12, 6);
                                stage = 21;
                            }
                            else
                                stage = 5;
                        }
                        else if (f.time > 33)
                            stage = 5;
                        break;
                    case 21:
                        if (Vector3.Distance(f.Find("zhou").Point, new Vector3(12, 0, 6)) < 1.34f && f.station == "海岬灯塔")
                        {
                            Trace("Arrived together / tower");
                            Snap("04b-tower");
                            stage = 5;
                        }
                        else if (f.time > 40)
                            stage = 5;
                        break;
                    case 5:
                        listening = null;
                        overview = true;
                        Send("speed", 3);
                        stage = 12;
                        break;
                }
            }
            switch (stage)
            {
                case 12:
                    if (f.time > 49 && (f.cargo > 0 || f.model == "live"))
                    {
                        overview = true;
                        stage++;
                    }
                    break;
                case 13:
                    if (f.time > 54)
                    {
                        Snap("05-island");
                        stage++;
                    }
                    break;
                case 14:
                    if (tourMode != "observe")
                        Send("walk", 5, -11.5f);
                    stage++;
                    break;
                case 15:
                    if (f.time > 77)
                    {
                        Snap("06-dusk");
                        stage++;
                    }
                    break;
                case 16:
                    if (tourMode != "observe")
                    {
                        overview = false;
                        yaw = 170;
                        zoom = 17;
                        pitch = 31;
                    }
                    stage++;
                    break;
                case 17:
                    if (f.time > 105)
                    {
                        Snap("07-ferry");
                        bool expected = tourMode == "hold" ? f.missed == 1 && !f.lit && f.Player.item == "灯芯匣" : f.docked && f.ships == 1;
                        // In a live run the residents are free to change plans.
                        // Validate the ship rule against the actual light.
                        if (f.model == "live")
                            expected = f.ships + f.missed == 1 && f.docked == f.lit && f.shipped == (f.docked ? f.cargo : 0);
                        if (tourMode == "observe")
                            expected &= Vector3.Distance(f.Player.Point, new Vector3(0, 0, -1.8f)) < .01f;
                        Trace((expected ? "Outcome OK" : "Unexpected outcome") + " / " + tourMode);
                        stage++;
                    }
                    break;
                case 18:
                    journal = true;
                    stage++;
                    break;
                case 19:
                    Snap("08-journal");
                    stage++;
                    break;
                case 20:
                    if (File.Exists(Path.Combine(tourPath, "08-journal.png")))
                    {
                        Trace("tour complete");
                        Application.Quit();
                        stage++;
                    }
                    break;
            }
        }
    }
}
