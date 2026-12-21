using System;
using UnityEditor;
using UnityEditor.Build.Reporting;
using UnityEditor.SceneManagement;
using UnityEngine;

public static class TidewatchBuild
{
    public static void Build()
    {
        string target = Environment.GetEnvironmentVariable("TIDEWATCH_BUILD");
        if (string.IsNullOrWhiteSpace(target))
            throw new InvalidOperationException("Missing Player build path");
        var scene = EditorSceneManager.NewScene(NewSceneSetup.EmptyScene, NewSceneMode.Single);
        const string path = "Assets/Harbor.unity";
        if (!EditorSceneManager.SaveScene(scene, path))
            throw new InvalidOperationException("Cannot save Harbor");
        PlayerSettings.productName = "潮灯港";
        PlayerSettings.companyName = "Perspectra";
        PlayerSettings.runInBackground = true;
        PlayerSettings.defaultScreenWidth = 1440;
        PlayerSettings.defaultScreenHeight = 900;
        PlayerSettings.resizableWindow = true;
        PlayerSettings.fullScreenMode = FullScreenMode.Windowed;
        PlayerSettings.colorSpace = ColorSpace.Linear;
        PlayerSettings.SetUseDefaultGraphicsAPIs(BuildTarget.StandaloneWindows64, false);
        PlayerSettings.SetGraphicsAPIs(BuildTarget.StandaloneWindows64, new[] { UnityEngine.Rendering.GraphicsDeviceType.Direct3D11 });
        var result = BuildPipeline.BuildPlayer(new[] { path }, target, BuildTarget.StandaloneWindows64, BuildOptions.None);
        if (result.summary.result != BuildResult.Succeeded)
            throw new InvalidOperationException("Windows Player build failed: " + result.summary.result);
        Debug.Log("TIDEWATCH_BUILD_OK");
    }
}
