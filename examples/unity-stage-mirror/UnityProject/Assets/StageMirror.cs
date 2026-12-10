using System;
using System.Collections;
using System.Text.RegularExpressions;
using UnityEngine;
using UnityEngine.Networking;

public sealed class StageMirror : MonoBehaviour
{
    [Serializable] sealed class Unit { public string name, team; public int hp, maxHp; }
    [Serializable] sealed class Frame { public int version, revision, round; public string activityId; public Unit[] units; }
    [Serializable] sealed class Draw
    {
        public string outcome, activityId;
        public int revision, round, pid;
        public Unit[] units;
    }
    Frame frame;
    string status = "waiting";
    int serial, drawn = -1;
    float highlightUntil;
    Font labels;

    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void Mount() { new GameObject("RPG mirror (read-only)").AddComponent<StageMirror>(); }

    void Start()
    {
        Application.runInBackground = true;
        labels = Font.CreateDynamicFontFromOSFont(new[] { "Microsoft YaHei UI", "Segoe UI" }, 20);
        string url = Environment.GetEnvironmentVariable("PERSPECTRA_STAGE_MIRROR_URL") ?? "";
        string token = Environment.GetEnvironmentVariable("PERSPECTRA_STAGE_MIRROR_TOKEN") ?? "";
        string activityId = Environment.GetEnvironmentVariable("PERSPECTRA_STAGE_MIRROR_ACTIVITY") ?? "";
        if (!Regex.IsMatch(url, "^http://127[.]0[.]0[.]1:[0-9]{1,5}/stage-mirror/v1/view$")
            || !Regex.IsMatch(token, "^[0-9a-f]{64}$") || !Regex.IsMatch(activityId, "^[A-Za-z0-9._:-]{1,160}$"))
        {
            Clear("not-paired");
            return;
        }
        StartCoroutine(Poll(url, token, activityId));
    }

    IEnumerator Poll(string url, string token, string activityId)
    {
        while (true)
        {
            using (var request = UnityWebRequest.Get(url))
            {
                request.timeout = 2;
                request.redirectLimit = 0;
                request.SetRequestHeader("Authorization", "Bearer " + token);
                request.SetRequestHeader("X-Perspectra-Stage-Activity", activityId);
                yield return request.SendWebRequest();
                if (request.responseCode == 401 || request.responseCode == 403 || request.responseCode == 410)
                {
                    Clear("cleared");
                    yield break;
                }
                if (request.result != UnityWebRequest.Result.Success)
                    Clear("offline");
                else
                {
                    Frame next = Decode(request.downloadHandler.text, activityId);
                    if (next == null) Clear("offline");
                    else if (frame == null || next.revision > frame.revision)
                    {
                        status = frame == null ? "snapshot" : "updated";
                        highlightUntil = frame == null ? 0 : Time.unscaledTime + .7f;
                        frame = next;
                        serial++;
                    }
                }
            }
            yield return new WaitForSecondsRealtime(.22f);
        }
    }

    static Frame Decode(string raw, string activityId)
    {
        if (string.IsNullOrEmpty(raw) || raw.Length > 16384) return null;
        Frame input;
        try { input = JsonUtility.FromJson<Frame>(raw); } catch (ArgumentException) { return null; }
        if (input == null || input.version != 1 || input.activityId != activityId ||
            input.revision < 0 || input.round < 1 || input.units == null || input.units.Length == 0 || input.units.Length > 24)
            return null;
        foreach (Unit unit in input.units)
            if (unit == null || string.IsNullOrEmpty(unit.name) || unit.name.Length > 80 ||
                (unit.team != "party" && unit.team != "enemy") || unit.hp < 0 || unit.maxHp < 1 || unit.hp > unit.maxHp)
                return null;
        return input;
    }

    void Clear(string reason)
    {
        if (frame == null && status == reason) return;
        frame = null;
        status = reason;
        highlightUntil = 0;
        serial++;
    }

    void OnGUI()
    {
        var original = GUI.skin.font;
        if (labels != null) GUI.skin.font = labels;
        GUILayout.BeginArea(new Rect(32, 26, Screen.width - 64, Screen.height - 52), GUI.skin.box);
        GUILayout.Label("PERSPECTRA · RPG STAGE MIRROR");
        GUILayout.Label("Read-only view. All moves stay in the web game.");
        Frame drawnFrame = frame;
        if (drawnFrame == null)
            GUILayout.Box("NO ACTIVE AUTHORIZED STAGE  /  " + status.ToUpperInvariant(), GUILayout.Height(76));
        else
        {
            GUILayout.Box("ROUND " + drawnFrame.round + "   /   REVISION " + drawnFrame.revision, GUILayout.Height(45));
            Color before = GUI.color;
            foreach (Unit unit in drawnFrame.units)
            {
                GUI.color = unit.team == "party" ? new Color(.44f,.84f,.97f) : new Color(1f,.62f,.32f);
                if (Time.unscaledTime < highlightUntil) GUI.color = Color.Lerp(GUI.color, Color.white, .4f);
                GUILayout.Box(unit.name + "    HP " + unit.hp + " / " + unit.maxHp, GUILayout.Height(49));
            }
            GUI.color = before;
        }
        GUILayout.EndArea();
        GUI.skin.font = original;
        // Evidence describes the same frame actually drawn by the IMGUI Repaint pass, not the network receive handler.
        if (Event.current.type != EventType.Repaint || serial == drawn) return;
        drawn = serial;
        Debug.Log("PERSPECTRA_STAGE_DRAW " + JsonUtility.ToJson(new Draw {
            outcome = status, activityId = drawnFrame?.activityId ?? "", revision = drawnFrame?.revision ?? -1,
            round = drawnFrame?.round ?? 0, units = drawnFrame?.units ?? Array.Empty<Unit>(),
            pid = System.Diagnostics.Process.GetCurrentProcess().Id,
        }));
    }

    void OnDestroy() { if (labels != null) Destroy(labels); }
}
