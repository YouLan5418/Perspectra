using System;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class MirrorBuild
{
    public static void Build()
    {
        string target = Environment.GetEnvironmentVariable("PERSPECTRA_STAGE_MIRROR_BUILD");
        if (string.IsNullOrWhiteSpace(target)) throw new InvalidOperationException("Missing local Player build path");
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        const string path = "Assets/GeneratedMirror.unity";
        if (!EditorSceneManager.SaveScene(scene, path)) throw new InvalidOperationException("Cannot save mirror scene");
        PlayerSettings.productName = "Perspectra Stage Mirror";
        PlayerSettings.companyName = "Perspectra";
        PlayerSettings.runInBackground = true;
        var result = BuildPipeline.BuildPlayer(new[] {path}, target, BuildTarget.StandaloneWindows64, BuildOptions.None);
        if (result.summary.result != UnityEditor.Build.Reporting.BuildResult.Succeeded)
            throw new InvalidOperationException("Windows Player build failed: " + result.summary.result);
        Debug.Log("PERSPECTRA_STAGE_MIRROR_BUILD_OK");
    }
}
