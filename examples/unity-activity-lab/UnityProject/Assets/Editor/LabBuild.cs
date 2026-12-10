using UnityEditor;
using UnityEditor.SceneManagement;
using System;
using UnityEngine;
public static class LabBuild
{
    const string ScenePath = "Assets/GeneratedLab.unity";

    [MenuItem("Perspectra Lab/Open Lab Scene")]
    public static void OpenScene()
    {
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        Check(EditorSceneManager.SaveScene(scene, ScenePath), "Cannot save the generated lab scene");
    }

    static void Check(bool ok, string error) { if (!ok) throw new InvalidOperationException(error); }

    public static void Build()
    {
        var target = Environment.GetEnvironmentVariable("PERSPECTRA_UNITY_ACTIVITY_BUILD");
        Check(!string.IsNullOrWhiteSpace(target), "Set PERSPECTRA_UNITY_ACTIVITY_BUILD");
        OpenScene();
        PlayerSettings.companyName = "Perspectra";
        PlayerSettings.productName = "The Brass Room";
        PlayerSettings.runInBackground = true;
        var result = BuildPipeline.BuildPlayer(new[] { ScenePath }, target, BuildTarget.StandaloneWindows64, BuildOptions.None);
        Check(result.summary.result == UnityEditor.Build.Reporting.BuildResult.Succeeded, "Windows player build failed: " + result.summary.result);
        Debug.Log("PERSPECTRA_UNITY_ACTIVITY_BUILD_OK");
    }
}
