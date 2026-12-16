using HarmonyLib;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Combat.History;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.Orbs;

namespace Sts2Headless;

// Only installed in a disposable process, after the room has been replayed.
internal static class TargetPreview
{
    private static readonly List<(string Source, Task<IEnumerable<Creature>> Targets)> Hits = new();

    public static void RecordLightning(Task<IEnumerable<Creature>> __result, bool isEvoke)
        => Hits.Add((isEvoke ? "evoke" : "lightning", __result));

    public static void RecordCard(Creature receiver, CardModel? cardSource)
    {
        if (cardSource != null && receiver.IsEnemy)
            Hits.Add((cardSource.Id.Entry, Task.FromResult<IEnumerable<Creature>>(new[] { receiver })));
    }

    public static Dictionary<string, object?> Run(RunSimulator sim, string action, Dictionary<string, object?>? args)
    {
        if (Environment.GetEnvironmentVariable("STS2_PREVIEW_WORKER") != "1" ||
            action is not ("play_card" or "end_turn"))
            throw new InvalidOperationException("Target previews require a disposable combat worker");
        var enemies = CombatManager.Instance.DebugOnlyGetState()!.Enemies.Where(e => e.IsAlive).ToList();
        var harmony = new Harmony("sts2headless.preview");
        harmony.Patch(AccessTools.Method(typeof(LightningOrb), "ApplyLightningDamage"),
            postfix: new HarmonyMethod(typeof(TargetPreview), nameof(RecordLightning)));
        harmony.Patch(AccessTools.Method(typeof(CombatHistory), "DamageReceived"),
            prefix: new HarmonyMethod(typeof(TargetPreview), nameof(RecordCard)));
        var result = sim.ExecuteAction(action, args);
        if (result["type"] as string == "error") return result;
        var hits = Hits.SelectMany(hit => hit.Targets.GetAwaiter().GetResult()
            .Select(target => new { source = hit.Source, index = enemies.IndexOf(target) })).ToArray();
        return new() { ["type"] = "target_preview", ["hits"] = hits, ["decision"] = result.GetValueOrDefault("decision") };
    }
}
