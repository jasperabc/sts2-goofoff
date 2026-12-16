using System.Reflection;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Commands;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Events;
using MegaCrit.Sts2.Core.Entities.Ascension;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Extensions;
using MegaCrit.Sts2.Core.Factories;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.Helpers;
using MegaCrit.Sts2.Core.HoverTips;
using MegaCrit.Sts2.Core.Map;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.CardPools;
using MegaCrit.Sts2.Core.Models.Characters;
using MegaCrit.Sts2.Core.Models.Enchantments;
using MegaCrit.Sts2.Core.Models.Events;
using MegaCrit.Sts2.Core.Models.Potions;
using MegaCrit.Sts2.Core.Models.Relics;
using MegaCrit.Sts2.Core.Multiplayer;
using MegaCrit.Sts2.Core.Random;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Entities.CardRewardAlternatives;
using MegaCrit.Sts2.Core.Entities.Merchant;
using MegaCrit.Sts2.Core.Entities.RestSite;
using MegaCrit.Sts2.Core.Rewards;
using MegaCrit.Sts2.Core.Rooms;
using MegaCrit.Sts2.Core.Models.Powers;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.TestSupport;
using HarmonyLib;
using MegaCrit.Sts2.Core.Localization;
using MegaCrit.Sts2.Core.Multiplayer.Serialization;
using MegaCrit.Sts2.Core.Saves;
using MegaCrit.Sts2.Core.Unlocks;

namespace Sts2Headless;

/// <summary>
/// Synchronization context that executes continuations inline immediately.
/// Task.Yield() posts to SynchronizationContext.Current — by executing inline,
/// the yield becomes a no-op and the entire async chain runs synchronously.
/// Uses a recursion guard to queue nested posts and drain them after.
/// </summary>
internal class InlineSynchronizationContext : SynchronizationContext
{
    private readonly Queue<(SendOrPostCallback, object?)> _queue = new();
    private bool _executing;

    public override void Post(SendOrPostCallback d, object? state)
    {
        if (_executing)
        {
            _queue.Enqueue((d, state));
            return;
        }
        // removed debug log

        // Execute inline immediately, then drain any nested posts
        _executing = true;
        try
        {
            d(state);
            // Drain any callbacks that were queued during execution
            while (_queue.Count > 0)
            {
                var (cb, st) = _queue.Dequeue();
                cb(st);
            }
        }
        finally
        {
            _executing = false;
        }
    }

    public override void Send(SendOrPostCallback d, object? state)
    {
        d(state);
    }

    public void Pump()
    {
        // Drain any remaining queued callbacks
        while (_queue.Count > 0)
        {
            var (cb, st) = _queue.Dequeue();
            _executing = true;
            try { cb(st); }
            finally { _executing = false; }
        }
    }
}

/// <summary>
/// Bilingual localization lookup — loads eng/zhs JSON files for display names.
/// </summary>
internal class LocLookup
{
    private readonly Dictionary<string, Dictionary<string, string>> _eng = new();
    private readonly Dictionary<string, Dictionary<string, string>> _zhs = new();

    public LocLookup()
    {
        var baseDir = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..");
        Load(Path.Combine(baseDir, "localization_eng"), _eng);
        Load(Path.Combine(baseDir, "localization_zhs"), _zhs);
    }

    private static void Load(string dir, Dictionary<string, Dictionary<string, string>> target)
    {
        if (!Directory.Exists(dir)) return;
        foreach (var file in Directory.GetFiles(dir, "*.json"))
        {
            try
            {
                var name = Path.GetFileNameWithoutExtension(file);
                var data = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(File.ReadAllText(file));
                if (data != null) target[name] = data;
            }
            catch { }
        }
    }

    /// <summary>Get bilingual name: "English / 中文" or just the key if not found.</summary>
    public string Name(string table, string key)
    {
        var en = _eng.GetValueOrDefault(table)?.GetValueOrDefault(key);
        var zh = _zhs.GetValueOrDefault(table)?.GetValueOrDefault(key);
        if (en != null && zh != null && en != zh) return $"{en} / {zh}";
        return en ?? zh ?? key;
    }

    public string? En(string table, string key) => _eng.GetValueOrDefault(table)?.GetValueOrDefault(key);
    public string? Zh(string table, string key) => _zhs.GetValueOrDefault(table)?.GetValueOrDefault(key);

    /// <summary>Strip BBCode tags like [gold], [/blue], [b], [sine], etc.</summary>
    private static string StripBBCode(string text)
    {
        return System.Text.RegularExpressions.Regex.Replace(text, @"\[/?[a-zA-Z_][a-zA-Z0-9_=]*\]", "");
    }

    /// <summary>Language for JSON output: "en" or "zh". Default: "en".</summary>
    public string Lang { get; set; } = "en";

    /// <summary>Return localized string for JSON output based on Lang setting.</summary>
    public string Bilingual(string table, string key)
    {
        if (Lang == "zh")
        {
            var zh = _zhs.GetValueOrDefault(table)?.GetValueOrDefault(key);
            if (zh != null) return StripBBCode(zh);
        }
        var en = _eng.GetValueOrDefault(table)?.GetValueOrDefault(key) ?? key;
        return StripBBCode(en);
    }

    // Convenience helpers using ModelId
    public string Card(string entry) => Bilingual("cards", entry + ".title");
    public string Monster(string entry)
    {
        var key = entry + ".name";
        var result = Bilingual("monsters", key);
        // If no dedicated entry, fall back to the base segment key (e.g. DECIMILLIPEDE_SEGMENT_FRONT → DECIMILLIPEDE_SEGMENT)
        if (result == key)
        {
            var lastUnderscore = entry.LastIndexOf('_');
            if (lastUnderscore > 0)
            {
                var baseEntry = entry[..lastUnderscore];
                var baseKey = baseEntry + ".name";
                var baseResult = Bilingual("monsters", baseKey);
                if (baseResult != baseKey) return baseResult;
            }
        }
        return result;
    }
    public string Relic(string entry) => Bilingual("relics", entry + ".title");
    public string Potion(string entry) => Bilingual("potions", entry + ".title");
    public string Power(string entry) => Bilingual("powers", entry + ".title");
    public string Event(string entry) => Bilingual("events", entry + ".title");
    public string Act(string entry) => Bilingual("acts", entry + ".title");
    public string Encounter(string entry) => Bilingual("encounters", entry + ".title");

    /// <summary>Resolve a full loc key like "TABLE.KEY.SUB" by searching all tables.</summary>
    public string BilingualFromKey(string locKey)
    {
        if (Lang == "zh")
        {
            foreach (var tableName in _zhs.Keys)
            {
                var zh = _zhs.GetValueOrDefault(tableName)?.GetValueOrDefault(locKey);
                if (zh != null) return zh;
            }
        }
        foreach (var tableName in _eng.Keys)
        {
            var en = _eng.GetValueOrDefault(tableName)?.GetValueOrDefault(locKey);
            if (en != null) return en;
        }
        return locKey;
    }

    public bool IsLoaded => _eng.Count > 0;
}

/// <summary>
/// Full run simulator — manages the game lifecycle from character selection
/// through map navigation, combat, events, rest sites, shops, and act transitions.
/// Drives the engine forward until it hits a "decision point" requiring external input.
/// </summary>
public class RunSimulator
{
    private static int? _expectedSaveSchemaVersion;
    private static bool _expectedSaveSchemaVersionReady;
    private static readonly object _expectedSaveSchemaVersionLock = new();

    private RunState? _runState;
    private static bool _modelDbInitialized;
    private static readonly InlineSynchronizationContext _syncCtx = new();
    private readonly ManualResetEventSlim _turnStarted = new(false);
    private readonly ManualResetEventSlim _combatEnded = new(false);
    private static readonly LocLookup _loc = new();
    // Event choices run outside ActionExecutor and may pause for external selections.
    // Keep their task until the whole continuation finishes, not just the first prompt.
    private Task? _pendingEventOptionTask;
    private bool _combatTurnTimedOut;
    private bool _combatHandlersRegistered;

    // Pending rewards for card selection (populated after combat, before proceeding)
    private List<Reward>? _pendingRewards;
    private CardReward? _pendingCardReward;
    private readonly Queue<CardReward> _pendingCardRewardQueue = new();
    private readonly Queue<Reward> _pendingInteractiveRewards = new();
    private Task? _pendingBackgroundRewardTask;
    private bool _fakeMerchantLeft;
    private List<CardRewardAlternative> _pendingCardAlternatives = new();
    private readonly List<PotionReward> _pendingPotionRewards = new();
    private static readonly List<PotionReward> _pendingCustomPotionRewards = new();
    internal static MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame? ActiveCrystalSphere;
    private List<Dictionary<string, object?>>? _lastTreasureLoot;
    private bool _rewardsProcessed;
    private int _goldBeforeCombat;
    private int _lastKnownHp;
    private readonly HeadlessCardSelector _cardSelector = new();
    // Pending bundle selection (Scroll Boxes: pick 1 of N packs)
    private IReadOnlyList<IReadOnlyList<CardModel>>? _pendingBundles;
    private TaskCompletionSource<IEnumerable<CardModel>>? _pendingBundleTcs;
    private List<Dictionary<string, object?>>? _lastCollectedRewards;

    public Dictionary<string, object?> GetAuditIds()
    {
        EnsureModelDbInitialized();
        var events = ModelDb.AllEvents
            .Where(e => !e.GetType().Name.Contains("Mock", StringComparison.OrdinalIgnoreCase) &&
                        !e.GetType().Name.Contains("Deprecated", StringComparison.OrdinalIgnoreCase))
            .Select(e => new Dictionary<string, object?> { ["cls"] = e.GetType().Name, ["id"] = e.Id.Entry })
            .OrderBy(e => e["id"]?.ToString())
            .ToList();
        var encounters = ModelDb.AllEncounters
            .Where(e => !e.GetType().Name.Contains("Mock", StringComparison.OrdinalIgnoreCase) &&
                        !e.GetType().Name.Contains("Deprecated", StringComparison.OrdinalIgnoreCase) &&
                        !e.GetType().Name.Contains("Tutorial", StringComparison.OrdinalIgnoreCase))
            .Select(e => new Dictionary<string, object?> { ["cls"] = e.GetType().Name, ["id"] = e.Id.Entry })
            .OrderBy(e => e["id"]?.ToString())
            .ToList();
        var relics = ModelDb.AllRelics
            .Where(r => !r.GetType().Name.Contains("Mock", StringComparison.OrdinalIgnoreCase) &&
                        !r.GetType().Name.Contains("Deprecated", StringComparison.OrdinalIgnoreCase))
            .Select(r => new Dictionary<string, object?>
            {
                ["cls"] = r.GetType().Name,
                ["id"] = r.Id.Entry,
                ["rarity"] = r.Rarity.ToString(),
            })
            .OrderBy(r => r["id"]?.ToString())
            .ToList();
        return new Dictionary<string, object?>
        {
            ["type"] = "audit_ids",
            ["events"] = events,
            ["encounters"] = encounters,
            ["relics"] = relics,
        };
    }

    public Dictionary<string, object?> GetCatalog(string lang = "en")
    {
        try
        {
            if (_runState != null)
                CleanUp();
            _loc.Lang = lang;
            EnsureModelDbInitialized();
            SyncLocManagerLanguage(lang);

            var characters = ModelDb.AllCharacters.Select(c =>
            {
                var entry = c.Id.Entry;
                var relics = (c.StartingRelics ?? Enumerable.Empty<RelicModel>()).Select(r =>
                {
                    var vars = new Dictionary<string, object?>();
                    try { foreach (var dv in r.DynamicVars.Values) vars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
                    return new Dictionary<string, object?>
                    {
                        ["id"] = r.Id.Entry,
                        ["name"] = _loc.Relic(r.Id.Entry),
                        ["description"] = _loc.Bilingual("relics", r.Id.Entry + ".description"),
                        ["vars"] = vars.Count > 0 ? vars : null,
                    };
                }).ToList();

                return new Dictionary<string, object?>
                {
                    ["id"] = c.GetType().Name,
                    ["entry"] = entry,
                    ["name"] = _loc.Bilingual("characters", entry + ".title"),
                    ["short_name"] = _loc.Bilingual("characters", entry + ".shortTitle"),
                    ["description"] = _loc.Bilingual("characters", entry + ".description"),
                    ["starting_hp"] = c.StartingHp,
                    ["starting_gold"] = c.StartingGold,
                    ["base_orb_slots"] = c.BaseOrbSlotCount,
                    ["base_arrow_slots"] = c.BaseArrowSlotCount,
                    ["relics"] = relics,
                };
            }).ToList();

            var ascValues = Enum.GetValues<AscensionLevel>()
                .Select(a => (int)a)
                .Distinct()
                .OrderBy(v => v)
                .ToList();
            var ascensions = ascValues.Select(lvl =>
            {
                var key = $"LEVEL_{lvl:D2}";
                return new Dictionary<string, object?>
                {
                    ["level"] = lvl,
                    ["id"] = ((AscensionLevel)lvl).ToString(),
                    ["title"] = _loc.Bilingual("ascension", key + ".title"),
                    ["description"] = _loc.Bilingual("ascension", key + ".description"),
                };
            }).ToList();

            var dreadRules = new List<string>();
            for (int i = 1; i <= 6; i++)
            {
                var rk = $"DREAD_RULE_{i:D2}";
                var txt = _loc.Bilingual("ascension", rk);
                if (!string.IsNullOrEmpty(txt) && txt != rk) dreadRules.Add(txt);
            }

            var modeDescs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
            {
                ["Standard"] = _loc.Bilingual("game_modes", "SINGLE_PLAYER_STANDARD.description"),
                ["Daily"] = _loc.Bilingual("game_modes", "SINGLE_PLAYER_DAILY_RUN.description"),
                ["Blitz"] = _loc.Bilingual("ascension", "BLITZ.NEOW.description"),
                ["Dread"] = string.Join(" ", dreadRules),
            };
            var gameModes = Enum.GetValues<GameMode>()
                .Where(m => m != GameMode.None)
                .Select(m =>
                {
                    var id = m.ToString();
                    var low = id.ToLowerInvariant();
                    var title = _loc.Bilingual("ascension", $"PORTRAIT_GAME_MODE.{low}");
                    if (title == $"PORTRAIT_GAME_MODE.{low}") title = id;
                    return new Dictionary<string, object?>
                    {
                        ["id"] = id,
                        ["title"] = title,
                        ["description"] = modeDescs.TryGetValue(id, out var d) ? d : "",
                        ["rules"] = m == GameMode.Dread ? dreadRules : null,
                    };
                }).ToList();

            var modifiers = new List<Dictionary<string, object?>>();
            foreach (var m in ModelDb.GoodModifiers)
            {
                modifiers.Add(new Dictionary<string, object?>
                {
                    ["id"] = m.Id.Entry,
                    ["kind"] = "good",
                    ["title"] = _loc.Bilingual("modifiers", m.Id.Entry + ".title"),
                    ["description"] = _loc.Bilingual("modifiers", m.Id.Entry + ".description"),
                });
            }
            foreach (var m in ModelDb.BadModifiers)
            {
                modifiers.Add(new Dictionary<string, object?>
                {
                    ["id"] = m.Id.Entry,
                    ["kind"] = "bad",
                    ["title"] = _loc.Bilingual("modifiers", m.Id.Entry + ".title"),
                    ["description"] = _loc.Bilingual("modifiers", m.Id.Entry + ".description"),
                });
            }

            var exclusive = ModelDb.MutuallyExclusiveModifiers
                .Select(set => set.Select(m => m.Id.Entry).ToList())
                .ToList();

            var keywords = new Dictionary<string, Dictionary<string, string>>();
            foreach (var kw in Enum.GetValues<CardKeyword>())
            {
                if (kw == CardKeyword.None) continue;
                var key = StringHelper.SnakeCase(kw.ToString()).ToUpperInvariant();
                var title = _loc.Bilingual("card_keywords", key + ".title");
                var desc = _loc.Bilingual("card_keywords", key + ".description");
                keywords[kw.ToString()] = new Dictionary<string, string>
                {
                    ["title"] = title != key + ".title" ? title : kw.ToString(),
                    ["description"] = desc != key + ".description" ? desc : "",
                };
            }

            return new Dictionary<string, object?>
            {
                ["type"] = "catalog",
                ["characters"] = characters,
                ["game_modes"] = gameModes,
                ["custom_mode"] = new Dictionary<string, object?>
                {
                    ["title"] = _loc.Bilingual("game_modes", "SINGLE_PLAYER_CUSTOM.title"),
                    ["description"] = _loc.Bilingual("game_modes", "SINGLE_PLAYER_CUSTOM.description"),
                },
                ["ascensions"] = ascensions,
                ["max_ascension"] = ascValues.Count > 0 ? ascValues[^1] : 10,
                ["modifiers"] = modifiers,
                ["mutually_exclusive_modifiers"] = exclusive,
                ["keywords"] = keywords,
            };
        }
        catch (Exception ex)
        {
            return ErrorWithTrace("GetCatalog failed", ex);
        }
    }

    public Dictionary<string, object?> StartRun(
        string character,
        int ascension = 0,
        string? seed = null,
        string lang = "en",
        string? gameMode = null,
        bool isCustom = false,
        List<string>? modifierIds = null)
    {
        try
        {
            if (_runState != null)
                CleanUp();
            LocPatches.ClearRecentDeckUpgrades();
            _loc.Lang = lang;
            EnsureModelDbInitialized();
            SyncLocManagerLanguage(lang);

            var player = CreatePlayer(character);
            if (player == null)
                return Error($"Unknown character: {character}");

            var gm = GameMode.Standard;
            if (!string.IsNullOrWhiteSpace(gameMode) &&
                Enum.TryParse<GameMode>(gameMode, ignoreCase: true, out var parsedMode) &&
                parsedMode != GameMode.None)
            {
                gm = parsedMode;
            }

            var allMods = ModelDb.GoodModifiers.Concat(ModelDb.BadModifiers).ToList();
            var resolvedMods = new List<ModifierModel>();
            if (modifierIds != null)
            {
                foreach (var mid in modifierIds)
                {
                    if (string.IsNullOrWhiteSpace(mid)) continue;
                    var mod = allMods.FirstOrDefault(m =>
                        string.Equals(m.Id.Entry, mid, StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(m.GetType().Name, mid, StringComparison.OrdinalIgnoreCase));
                    if (mod != null)
                        resolvedMods.Add((ModifierModel)mod.ToMutable());
                }
            }
            var effectiveCustom = isCustom || resolvedMods.Count > 0;
            var clampedAsc = AscensionManager.ClampToMode(gm, ascension);

            var seedStr = seed ?? "headless_" + DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            Log($"Creating RunState with char={character}, mode={gm}, custom={effectiveCustom}, asc={clampedAsc}, mods={resolvedMods.Count}, seed={seedStr}");

            // Use CreateForTest which properly handles mutable copies internally
            _runState = RunState.CreateForTest(
                players: new[] { player },
                modifiers: resolvedMods,
                gameMode: gm,
                isCustomGame: effectiveCustom,
                ascensionLevel: clampedAsc,
                seed: seedStr
            );
            _combatTurnTimedOut = false;

            // Set up RunManager with test mode
            var netService = new NetSingleplayerGameService();
            RunManager.Instance.SetUpTest(_runState, netService);
            LocalContext.NetId = netService.NetId;

            // Force Neow event (blessing selection at start)
            _runState.ExtraFields.StartedWithNeow = true;

            // Generate rooms for all acts
            RunManager.Instance.GenerateRooms();
            Log("Rooms generated");

            // Launch the run
            RunManager.Instance.Launch();
            Log("Run launched");

            // Register event handlers for combat turn transitions (once per process)
            if (!_combatHandlersRegistered)
            {
                CombatManager.Instance.TurnStarted += _ => _turnStarted.Set();
                CombatManager.Instance.CombatEnded += _ => _combatEnded.Set();
                _combatHandlersRegistered = true;
            }
            _turnStarted.Reset();
            _combatEnded.Reset();

            // Finalize starting relics
            RunManager.Instance.FinalizeStartingRelics().GetAwaiter().GetResult();
            Log("Starting relics finalized");

            // Enter first act (generates map)
            RunManager.Instance.EnterAct(0, doTransition: false).GetAwaiter().GetResult();
            Log("Entered Act 0");

            // Register card selector for cards that need player choice
            InstallCardSelector();
            LocPatches._bundleSimRef = this;

            // Now we should be at the map — detect decision point
            return AttachPendingUpgradeNotice(DetectDecisionPoint());
        }
        catch (Exception ex)
        {
            return ErrorWithTrace("StartRun failed", ex);
        }
    }

    // ─── Test/Debug commands ───

    private static readonly System.Reflection.BindingFlags NonPublic =
        System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic;

    /// <summary>Get the backing List&lt;T&gt; behind an IReadOnlyList property via reflection.</summary>
    private static List<T>? GetBackingList<T>(object obj, string fieldName)
    {
        var field = obj.GetType().GetField(fieldName, NonPublic);
        return field?.GetValue(obj) as List<T>;
    }

    private static void SetField(object obj, string fieldName, object? value)
    {
        var field = obj.GetType().GetField(fieldName, NonPublic);
        field?.SetValue(obj, value);
    }

    public Dictionary<string, object?> SetPlayer(Dictionary<string, System.Text.Json.JsonElement> args)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];

            if (args.TryGetValue("hp", out var hpEl) && player.Creature != null)
                SetField(player.Creature, "_currentHp", hpEl.GetInt32());
            if (args.TryGetValue("max_hp", out var mhpEl) && player.Creature != null)
                SetField(player.Creature, "_maxHp", mhpEl.GetInt32());
            if (args.TryGetValue("gold", out var goldEl))
                player.Gold = goldEl.GetInt32();

            if (args.TryGetValue("relics", out var relicsEl))
            {
                var list = GetBackingList<RelicModel>(player, "_relics");
                if (list != null)
                {
                    list.Clear();
                    foreach (var rEl in relicsEl.EnumerateArray())
                    {
                        var id = rEl.GetString();
                        if (id == null) continue;
                        var model = ModelDb.GetById<RelicModel>(new ModelId("RELIC", id));
                        if (model != null)
                        {
                            var mut = model.ToMutable();
                            player.AddRelicInternal(mut, -1, silent: true);
                        }
                    }
                }
            }
            if (args.TryGetValue("deck", out var deckEl))
            {
                // Remove existing cards from RunState tracking
                foreach (var c in player.Deck.Cards.ToList())
                    _runState.RemoveCard(c);
                player.Deck.Clear(silent: true);
                // Add new cards via RunState.CreateCard (sets Owner + registers)
                foreach (var cEl in deckEl.EnumerateArray())
                {
                    var id = cEl.GetString();
                    if (id == null) continue;
                    var canonical = ModelDb.GetById<CardModel>(new ModelId("CARD", id));
                    if (canonical != null)
                    {
                        var card = _runState.CreateCard(canonical, player);
                        player.Deck.AddInternal(card, silent: true);
                    }
                }
            }
            if (args.TryGetValue("potions", out var potionsEl))
            {
                var slots = GetBackingList<PotionModel>(player, "_potionSlots")
                         ?? GetBackingList<PotionModel?>(player, "_potionSlots") as System.Collections.IList;
                if (slots != null)
                {
                    for (int i = 0; i < slots.Count; i++) slots[i] = null;
                    int idx = 0;
                    foreach (var pEl in potionsEl.EnumerateArray())
                    {
                        if (idx >= slots.Count) break;
                        var id = pEl.GetString();
                        if (id != null)
                        {
                            var model = ModelDb.GetById<PotionModel>(new ModelId("POTION", id));
                            // Inject a mutable instance (not the canonical model — that throws
                            // CanonicalModelException when the game reads potion.Owner) and set its
                            // Owner, or UsePotionAction fails with "without an owner!".
                            if (model != null)
                            {
                                var mutable = model.ToMutable();
                                mutable.Owner = player;
                                slots[idx] = mutable;
                            }
                        }
                        idx++;
                    }
                }
            }

            Log($"SetPlayer: hp={player.Creature?.CurrentHp} gold={player.Gold} relics={player.Relics.Count} deck={player.Deck?.Cards?.Count}");
            return new Dictionary<string, object?>
            {
                ["type"] = "ok",
                ["player"] = PlayerSummary(player),
            };
        }
        catch (Exception ex) { return ErrorWithTrace("SetPlayer failed", ex); }
    }

    public Dictionary<string, object?> ObtainRelic(string relicId)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var model = ModelDb.GetByIdOrNull<RelicModel>(new ModelId("RELIC", relicId));
            if (model == null) return Error($"Unknown relic: {relicId}");
            var mutable = model.ToMutable();
            Exception? bgEx = null;
            RunBackgroundWithSelectionYield(async () =>
            {
                try { await RelicCmd.Obtain(mutable, player); }
                catch (Exception ex) { bgEx = ex; throw; }
            }, $"ObtainRelic:{relicId}");
            DrainCustomPotionRewards();
            if (bgEx != null)
                return ErrorWithTrace($"ObtainRelic '{relicId}' failed", bgEx);
            return AttachPendingUpgradeNotice(DetectDecisionPoint());
        }
        catch (Exception ex) { return ErrorWithTrace($"ObtainRelic '{relicId}' failed", ex); }
    }

    public Dictionary<string, object?> EnterRoom(string roomType, string? encounter, string? eventId)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var runState = _runState;
            _rewardsProcessed = false;
            _pendingCardReward = null;
            _pendingCardRewardQueue.Clear();
            _pendingInteractiveRewards.Clear();
            _pendingBackgroundRewardTask = null;
            _fakeMerchantLeft = false;
            _pendingCardAlternatives.Clear();
            _pendingPotionRewards.Clear();
            lock (_pendingCustomPotionRewards) { _pendingCustomPotionRewards.Clear(); }
            ActiveCrystalSphere = null;
            _pendingRewards = null;
            _lastCollectedRewards = null;
            _lastTreasureLoot = null;
            Log($"EnterRoom: type={roomType} encounter={encounter} event={eventId}");

            AbstractRoom room;
            switch (roomType.ToLowerInvariant())
            {
                case "combat":
                case "monster":
                case "elite":
                {
                    if (string.IsNullOrEmpty(encounter))
                        encounter = "SHRINKER_BEETLE_WEAK"; // default encounter
                    var encModel = ModelDb.GetById<EncounterModel>(new ModelId("ENCOUNTER", encounter));
                    if (encModel == null) return Error($"Unknown encounter: {encounter}");
                    room = new CombatRoom(encModel.ToMutable(), runState);
                    break;
                }
                case "shop":
                    room = new MerchantRoom();
                    break;
                case "rest":
                case "rest_site":
                    room = new RestSiteRoom();
                    break;
                case "event":
                {
                    if (string.IsNullOrEmpty(eventId))
                        return Error("event requires 'event' parameter (e.g. CHANGELING_GROVE)");
                    var evModel = ModelDb.GetById<EventModel>(new ModelId("EVENT", eventId));
                    if (evModel == null) return Error($"Unknown event: {eventId}");
                    room = new EventRoom(evModel);
                    break;
                }
                case "treasure":
                    room = new TreasureRoom(_runState.CurrentActIndex);
                    break;
                default:
                    return Error($"Unknown room type: {roomType}");
            }

            RunManager.Instance.EnterRoom(room).GetAwaiter().GetResult();
            _syncCtx.Pump();
            WaitForActionExecutor();
            return AttachPendingUpgradeNotice(DetectDecisionPoint());
        }
        catch (Exception ex) { return ErrorWithTrace("EnterRoom failed", ex); }
    }

    public Dictionary<string, object?> SetDrawOrder(List<string> cardIds)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var pcs = player.PlayerCombatState;
            if (pcs?.DrawPile == null) return Error("Not in combat");

            var drawList = GetBackingList<CardModel>(pcs.DrawPile, "_cards");
            if (drawList == null) return Error("Cannot access draw pile");

            var newOrder = new List<CardModel>();
            var available = new List<CardModel>(drawList);
            foreach (var cardId in cardIds)
            {
                var match = available.FirstOrDefault(c =>
                    c.Id.Entry.Equals(cardId, StringComparison.OrdinalIgnoreCase));
                if (match != null)
                {
                    newOrder.Add(match);
                    available.Remove(match);
                }
            }
            newOrder.AddRange(available);

            drawList.Clear();
            drawList.AddRange(newOrder);

            Log($"SetDrawOrder: {newOrder.Count} cards, top={newOrder.FirstOrDefault()?.Id.Entry}");
            return new Dictionary<string, object?>
            {
                ["type"] = "ok",
                ["draw_pile_count"] = drawList.Count,
                ["top_cards"] = newOrder.Take(5).Select(c => _loc.Card(c.Id.Entry)).ToList(),
            };
        }
        catch (Exception ex) { return ErrorWithTrace("SetDrawOrder failed", ex); }
    }

    /// <summary>
    private void AttachCardExtras(Dictionary<string, object?> dict, CardModel c, bool includeCombatFlags = false)
    {
        try
        {
            if (c.EnergyCost?.CostsX == true)
                dict["costs_x"] = true;
        }
        catch { }

        try
        {
            // GetEnchantedReplayCount already includes base and temporary replay.
            int replay = c.GetEnchantedReplayCount();
            if (replay > 0)
                dict["replay_count"] = replay;
        }
        catch { }

        if (c.Enchantment != null)
        {
            var eid = c.Enchantment.Id.Entry;
            dict["enchantment"] = _loc.Bilingual("enchantments", eid + ".title");
            var edesc = _loc.Bilingual("enchantments", eid + ".description");
            if (!string.IsNullOrEmpty(edesc) && edesc != eid + ".description")
                dict["enchantment_desc"] = edesc;
            try { if (c.Enchantment.Amount != 0) dict["enchantment_amount"] = c.Enchantment.Amount; } catch { }
        }

        if (c.Affliction != null)
        {
            var aid = c.Affliction.Id.Entry;
            dict["affliction"] = _loc.Bilingual("afflictions", aid + ".title");
            var adesc = _loc.Bilingual("afflictions", aid + ".description");
            if (!string.IsNullOrEmpty(adesc) && adesc != aid + ".description")
                dict["affliction_desc"] = adesc;
            try { if (c.Affliction.Amount != 0) dict["affliction_amount"] = c.Affliction.Amount; } catch { }
        }

        if (includeCombatFlags)
        {
            if (c.Id.Entry == "HIDDEN_GEM") dict["has_draw_peek"] = true;
            try { if (c.ShouldGlowGold) dict["glow_gold"] = true; } catch { }
            try { if (c.ShouldGlowRed) dict["glow_red"] = true; } catch { }
            try
            {
                if (c.DynamicVars.ContainsKey("Cards"))
                {
                    var d = _loc.Bilingual("cards", c.Id.Entry + ".description");
                    if (d.Contains("抽") || d.Contains("Draw", StringComparison.OrdinalIgnoreCase))
                        dict["has_draw_peek"] = true;
                }
            }
            catch { }
        }
    }

    private static object? ExportDynamicVarValue(MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar dv, bool usePreview = false)
    {
        if (dv is MegaCrit.Sts2.Core.Localization.DynamicVars.StringVar sv)
            return sv.StringValue ?? "";
        if (dv is MegaCrit.Sts2.Core.Localization.DynamicVars.BoolVar bv)
            return bv.BoolVal;
        var dec = usePreview ? dv.PreviewValue : dv.BaseValue;
        if (dec == Math.Truncate(dec))
            return (int)dec;
        return (double)dec;
    }

    private void MergeLocVars(Dictionary<string, object?> dst, IReadOnlyDictionary<string, object>? locVars)
    {
        if (locVars == null) return;
        foreach (var kv in locVars)
        {
            if (kv.Value == null) continue;
            if (kv.Value is MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar dv)
                dst[kv.Key] = ExportDynamicVarValue(dv);
            else if (kv.Value is LocString ls)
            {
                var tr = _loc.Bilingual(ls.LocTable, ls.LocEntryKey);
                dst[kv.Key] = (!string.IsNullOrEmpty(tr) && tr != ls.LocEntryKey) ? tr : ls.GetFormattedText();
            }
            else if (kv.Value is bool or int or long or double or float or decimal or string)
                dst[kv.Key] = kv.Value is decimal d ? (d == Math.Truncate(d) ? (object)(int)d : (double)d) : kv.Value;
            else
                dst[kv.Key] = kv.Value.ToString();
        }
    }

    private Dictionary<string, object?> ExportCardPreview(CardModel c, bool usePreview = true)
    {
        var stats = new Dictionary<string, object?>();
        try
        {
            foreach (var dv in c.DynamicVars.Values)
                stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv, usePreview);
        }
        catch { }
        var kws = c.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
        var dict = new Dictionary<string, object?>
        {
            ["name"] = _loc.Card(c.Id.Entry),
            ["id"] = c.Id.Entry,
            ["cost"] = c.EnergyCost?.GetResolved() ?? 0,
            ["type"] = c.Type.ToString(),
            ["rarity"] = c.Rarity.ToString(),
            ["upgraded"] = c.IsUpgraded,
            ["upgrade_level"] = c.CurrentUpgradeLevel,
            ["stats"] = stats.Count > 0 ? stats : null,
            ["keywords"] = kws?.Count > 0 ? kws : null,
            ["description"] = _loc.Bilingual("cards", c.Id.Entry + ".description"),
        };
        AttachCardExtras(dict, c, false);
        return dict;
    }

    private List<CardModel> PredictDrawSequence(Player player, int count)
    {
        var result = new List<CardModel>();
        var pcs = player.PlayerCombatState;
        if (pcs == null || count <= 0) return result;
        var draw = GetBackingList<CardModel>(pcs.DrawPile, "_cards")?.ToList() ?? new List<CardModel>();
        var discard = GetBackingList<CardModel>(pcs.DiscardPile, "_cards")?.ToList() ?? new List<CardModel>();
        var shuffleRng = new Rng(_runState!.Rng.Shuffle.ToSerializable());

        while (result.Count < count)
        {
            if (draw.Count == 0)
            {
                if (discard.Count == 0) break;
                draw = discard.ToList();
                discard.Clear();
                draw.StableShuffle(shuffleRng);
            }
            result.Add(draw[0]);
            draw.RemoveAt(0);
        }
        return result;
    }

    /// <summary>
    /// 查看当前抽牌堆/弃牌堆与下次洗牌预测（index 0 = 堆顶，不修改真实 RNG）。
    /// </summary>
    public Dictionary<string, object?> PeekPiles()
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var pcs = player.PlayerCombatState;
            if (pcs == null) return Error("Not in combat");

            var drawCards = GetBackingList<CardModel>(pcs.DrawPile, "_cards") ?? new List<CardModel>();
            var discCards = GetBackingList<CardModel>(pcs.DiscardPile, "_cards") ?? new List<CardModel>();
            var exCards = GetBackingList<CardModel>(pcs.ExhaustPile, "_cards") ?? new List<CardModel>();

            var nextShuffle = new List<object>();
            if (discCards.Count > 0)
            {
                try
                {
                    var clonedShuffle = new Rng(_runState.Rng.Shuffle.ToSerializable());
                    var sim = discCards.ToList();
                    sim.StableShuffle(clonedShuffle);
                    foreach (var c in sim.Take(20))
                        nextShuffle.Add(ExportCardPreview(c));
                }
                catch { }
            }

            return new Dictionary<string, object?>
            {
                ["type"] = "peek",
                ["decision"] = "peek",
                ["draw"] = drawCards.Take(30).Select(c => (object)ExportCardPreview(c)).ToList(),
                ["draw_count"] = drawCards.Count,
                ["discard"] = discCards.Select(c => (object)ExportCardPreview(c)).ToList(),
                ["discard_count"] = discCards.Count,
                ["exhaust"] = exCards.Take(30).Select(c => (object)ExportCardPreview(c)).ToList(),
                ["exhaust_count"] = exCards.Count,
                ["next_shuffle"] = nextShuffle.Count > 0 ? nextShuffle : null,
                ["hand_count"] = pcs.Hand?.Cards?.Count ?? 0,
                ["round"] = pcs.TurnNumber,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekPiles failed", ex); }
    }

    /// <summary>
    /// 无副作用预测喝下指定药水的结果（克隆 RNG，绝不推进真实计数器）。
    /// </summary>
    public Dictionary<string, object?> PeekPotion(int potionIndex)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var potions = player.Potions?.ToList() ?? new List<PotionModel>();
            if (potionIndex < 0 || potionIndex >= potions.Count)
                return Error($"Invalid potion index: {potionIndex}");

            var potion = potions[potionIndex];
            var pid = potion.Id.Entry;
            var res = new Dictionary<string, object?>
            {
                ["type"] = "peek_potion",
                ["potion_index"] = potionIndex,
                ["potion_id"] = pid,
                ["potion_name"] = _loc.Potion(pid),
                ["supported"] = false,
            };

            if (potion is AttackPotion or SkillPotion or PowerPotion or ColorlessPotion)
            {
                var rngCopy = new Rng(_runState.Rng.CombatCardGeneration.ToSerializable());
                var constraint = player.RunState.CardMultiplayerConstraint;
                IEnumerable<CardModel> pool = potion switch
                {
                    AttackPotion => player.Character.CardPool
                        .GetUnlockedCards(player.UnlockState, constraint)
                        .Where(c => c.Type == CardType.Attack),
                    SkillPotion => player.Character.CardPool
                        .GetUnlockedCards(player.UnlockState, constraint)
                        .Where(c => c.Type == CardType.Skill),
                    PowerPotion => player.Character.CardPool
                        .GetUnlockedCards(player.UnlockState, constraint)
                        .Where(c => c.Type == CardType.Power),
                    _ => ModelDb.CardPool<ColorlessCardPool>()
                        .GetUnlockedCards(player.UnlockState, constraint),
                };
                var cards = CardFactory.GetDistinctForCombat(player, pool, 3, rngCopy).ToList();
                res["supported"] = true;
                res["kind"] = "choose_card";
                res["label"] = "喝下后三选一";
                res["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList();
                return res;
            }

            if (potion is OrobicAcid)
            {
                var rngCopy = new Rng(_runState.Rng.CombatCardGeneration.ToSerializable());
                var constraint = player.RunState.CardMultiplayerConstraint;
                var unlocked = player.Character.CardPool.GetUnlockedCards(player.UnlockState, constraint).ToList();
                var list = new List<CardModel>();
                list.AddRange(CardFactory.GetDistinctForCombat(player, unlocked.Where(c => c.Type == CardType.Attack), 1, rngCopy));
                list.AddRange(CardFactory.GetDistinctForCombat(player, unlocked.Where(c => c.Type == CardType.Skill), 1, rngCopy));
                list.AddRange(CardFactory.GetDistinctForCombat(player, unlocked.Where(c => c.Type == CardType.Power), 1, rngCopy));
                res["supported"] = true;
                res["kind"] = "choose_card";
                res["label"] = "获得攻/技/能各1张(0费)";
                res["cards"] = list.Select(c => ExportCardPreview(c, false)).ToList();
                return res;
            }

            if (potion is CosmicConcoction)
            {
                var rngCopy = new Rng(_runState.Rng.CombatCardGeneration.ToSerializable());
                var constraint = player.RunState.CardMultiplayerConstraint;
                int n = 3;
                try { n = potion.DynamicVars.Cards.IntValue; } catch { }
                var list = CardFactory.GetDistinctForCombat(
                    player,
                    ModelDb.CardPool<ColorlessCardPool>().GetUnlockedCards(player.UnlockState, constraint),
                    n,
                    rngCopy).ToList();
                res["supported"] = true;
                res["kind"] = "choose_card";
                res["label"] = $"获得 {list.Count} 张已升级无色牌";
                res["cards"] = list.Select(c =>
                {
                    var d = ExportCardPreview(c, false);
                    d["upgraded"] = true;
                    d["upgrade_level"] = 1;
                    return d;
                }).ToList();
                return res;
            }

            if (potion is BottledSong)
            {
                var rngCopy = new Rng(_runState.Rng.CombatCardGeneration.ToSerializable());
                var constraint = player.RunState.CardMultiplayerConstraint;
                var melodyTags = new[] { CardTag.Wah, CardTag.Cho, CardTag.Ki };
                var allUnlocked = player.UnlockState.CharacterCardPools
                    .SelectMany(cp => cp.GetUnlockedCards(player.UnlockState, constraint))
                    .Where(c => c.Tags.Any(t => melodyTags.Contains(t)))
                    .ToList();
                var list = new List<CardModel>();
                foreach (var tag in melodyTags)
                {
                    var picked = CardFactory.GetDistinctForCombat(player, allUnlocked.Where(c => c.Tags.Contains(tag)), 1, rngCopy).FirstOrDefault();
                    if (picked != null) list.Add(picked);
                }
                res["supported"] = true;
                res["kind"] = "choose_card";
                res["label"] = "获得旋律牌 (0费)";
                res["cards"] = list.Select(c => ExportCardPreview(c, false)).ToList();
                return res;
            }

            if (potion is BottledPotential && player.PlayerCombatState != null)
            {
                int n = 5;
                try { n = (int)potion.DynamicVars.Cards.BaseValue; } catch { }
                var pcs = player.PlayerCombatState;
                var combined = (GetBackingList<CardModel>(pcs.DiscardPile, "_cards") ?? new List<CardModel>()).ToList();
                combined.AddRange(GetBackingList<CardModel>(pcs.DrawPile, "_cards") ?? new List<CardModel>());
                combined.AddRange(pcs.Hand?.Cards ?? Enumerable.Empty<CardModel>());
                var shuffleRng = new Rng(_runState.Rng.Shuffle.ToSerializable());
                combined.StableShuffle(shuffleRng);
                var drawn = combined.Take(Math.Min(n, CardPile.MaxCardsInHand)).ToList();
                res["supported"] = true;
                res["kind"] = "draw_cards";
                res["label"] = $"洗牌后预计抽到 ({drawn.Count}张)";
                res["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                return res;
            }

            if (potion is GlowwaterPotion && player.PlayerCombatState != null)
            {
                int n = 10;
                try { n = (int)potion.DynamicVars.Cards.BaseValue; } catch { }
                var drawn = PredictDrawSequence(player, Math.Min(n, CardPile.MaxCardsInHand));
                res["supported"] = true;
                res["kind"] = "draw_cards";
                res["label"] = $"消耗手牌后预计抽到 ({drawn.Count}张)";
                res["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                return res;
            }

            if (potion is GamblersBrew && player.PlayerCombatState != null)
            {
                int maxDraw = player.PlayerCombatState.Hand?.Cards?.Count ?? 0;
                var drawn = PredictDrawSequence(player, maxDraw);
                res["supported"] = true;
                res["kind"] = "draw_cards";
                res["label"] = $"弃牌后依次抽到 (最多{drawn.Count}张)";
                res["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                return res;
            }

            if (potion is SwiftPotion or Clarity or CureAll)
            {
                int n = 3;
                try { n = (int)potion.DynamicVars.Cards.BaseValue; } catch { }
                var handCap = Math.Max(0, CardPile.MaxCardsInHand - (player.PlayerCombatState?.Hand?.Cards?.Count ?? 0));
                var drawn = PredictDrawSequence(player, Math.Min(n, handCap));
                res["supported"] = true;
                res["kind"] = "draw_cards";
                res["label"] = $"预计抽到 ({drawn.Count}张)";
                res["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                return res;
            }

            if (potion is DistilledChaos)
            {
                int n = 3;
                try { n = potion.DynamicVars.Repeat.IntValue; } catch { }
                var cards = PredictDrawSequence(player, n);
                res["supported"] = true;
                res["kind"] = "auto_play";
                res["label"] = $"将依次打出 ({cards.Count}张)";
                res["cards"] = cards.Select(c => ExportCardPreview(c)).ToList();
                return res;
            }

            if (potion is SneckoOil)
            {
                int n = 5;
                try { n = (int)potion.DynamicVars.Cards.BaseValue; } catch { }
                var pcs = player.PlayerCombatState;
                var handNow = pcs?.Hand?.Cards?.ToList() ?? new List<CardModel>();
                var drawCap = Math.Max(0, CardPile.MaxCardsInHand - handNow.Count);
                var drawn = PredictDrawSequence(player, Math.Min(n, drawCap));
                var allHand = handNow.Concat(drawn).ToList();
                var costRng = new Rng(_runState.Rng.CombatEnergyCosts.ToSerializable());
                var handCosts = new List<Dictionary<string, object?>>();
                foreach (var c in allHand)
                {
                    var preview = ExportCardPreview(c);
                    bool rand = false;
                    try
                    {
                        rand = !c.EnergyCost.CostsX && c.EnergyCost.GetWithModifiers(CostModifiers.None) >= 0;
                    }
                    catch { }
                    if (rand)
                        preview["new_cost"] = costRng.NextInt(4);
                    handCosts.Add(preview);
                }
                res["supported"] = true;
                res["kind"] = "snecko";
                res["label"] = $"抽 {drawn.Count} 张并随机费用";
                res["drawn"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                res["cards"] = handCosts;
                return res;
            }

            if (potion is EntropicBrew)
            {
                var rngCopy = new Rng(player.PlayerRng.NonCombatGeneration.ToSerializable());
                // Count open slots + the slot freed by consuming EntropicBrew itself
                int openSlots = (player.MaxPotionCount - potions.Count) + 1;
                var genPotions = new List<Dictionary<string, object?>>();
                for (int i = 0; i < openSlots; i++)
                {
                    var gp = PotionFactory.CreateRandomPotionOutOfCombat(player, rngCopy);
                    genPotions.Add(new Dictionary<string, object?>
                    {
                        ["id"] = gp.Id.Entry,
                        ["name"] = _loc.Potion(gp.Id.Entry),
                        ["rarity"] = gp.Rarity.ToString(),
                    });
                }
                res["supported"] = true;
                res["kind"] = "potions";
                res["label"] = $"预计获得 ({genPotions.Count}瓶)";
                res["potions"] = genPotions;
                return res;
            }

            // Generic draw-card potion fallback if it declares DynamicVars.Cards in combat
            if (player.PlayerCombatState != null && potion.DynamicVars.ContainsKey("Cards"))
            {
                try
                {
                    int n = (int)potion.DynamicVars.Cards.BaseValue;
                    if (n > 0)
                    {
                        var handCap = Math.Max(0, CardPile.MaxCardsInHand - (player.PlayerCombatState.Hand?.Cards?.Count ?? 0));
                        var drawn = PredictDrawSequence(player, Math.Min(n, handCap));
                        res["supported"] = true;
                        res["kind"] = "draw_cards";
                        res["label"] = $"预计抽到 ({drawn.Count}张)";
                        res["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList();
                        return res;
                    }
                }
                catch { }
            }

            return res;
        }
        catch (Exception ex) { return ErrorWithTrace("PeekPotion failed", ex); }
    }

    private Dictionary<string, object?>? PredictSingleTransform(CardModel card, Rng rng)
    {
        try
        {
            if (!card.IsTransformable) return null;
            bool inCombat = card.CombatState != null;
            var opts = CardFactory.GetDefaultTransformationOptions(card, inCombat).ToList();
            if (opts.Count == 0) return null;
            var chosen = rng.NextItem(opts);
            return chosen == null ? null : ExportCardPreview(chosen, false);
        }
        catch
        {
            return null;
        }
    }

    private Rng CloneActiveTransformRng(Player player)
    {
        if (_runState?.CurrentRoom is EventRoom evRoom &&
            evRoom.LocalMutableEvent is EventModel ev &&
            ev.Rng != null &&
            ev is AromaOfChaos or MorphicGrove or WhisperingHollow or Symbiote or Trial or EndlessConveyor)
        {
            return new Rng(ev.Rng.ToSerializable());
        }
        return new Rng(player.PlayerRng.Transformations.ToSerializable());
    }

    private Dictionary<string, object?> AttachPendingUpgradeNotice(Dictionary<string, object?> res)
    {
        var upgraded = LocPatches.DrainRecentDeckUpgrades();
        if (upgraded.Count > 0)
        {
            var exported = new List<Dictionary<string, object?>>();
            foreach (var c in upgraded)
            {
                try { exported.Add(ExportCardPreview(c, false)); } catch { }
            }
            if (exported.Count > 0)
                res["upgraded_cards"] = exported;
        }
        return res;
    }

    /// <summary>
    /// 无副作用预测变化牌结果（按事件/遗物自动选择 ev.Rng 或 PlayerRng.Transformations，支持单选与多选顺序推演）。
    /// </summary>
    public Dictionary<string, object?> PeekTransform(List<int>? selectedIndices = null)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var sourceCards = (_cardSelector.HasPending && _cardSelector.PendingOptions != null)
                ? _cardSelector.PendingOptions.ToList()
                : (player.Deck?.Cards?.Where(c => c != null).ToList() ?? new List<CardModel>());

            var workingRng = CloneActiveTransformRng(player);
            var selectedSet = new HashSet<int>();
            var selectedPreviews = new Dictionary<string, object?>();

            if (selectedIndices != null && selectedIndices.Count > 0)
            {
                foreach (var idx in selectedIndices)
                {
                    if (idx < 0 || idx >= sourceCards.Count || !selectedSet.Add(idx)) continue;
                    var pred = PredictSingleTransform(sourceCards[idx], workingRng);
                    if (pred != null) selectedPreviews[idx.ToString()] = pred;
                }
            }

            var nextPreviews = new Dictionary<string, object?>();
            for (int i = 0; i < sourceCards.Count; i++)
            {
                if (selectedSet.Contains(i)) continue;
                var probeRng = new Rng(workingRng.ToSerializable());
                var pred = PredictSingleTransform(sourceCards[i], probeRng);
                if (pred != null) nextPreviews[i.ToString()] = pred;
            }

            return new Dictionary<string, object?>
            {
                ["type"] = "peek_transform",
                ["selected"] = selectedPreviews,
                ["next"] = nextPreviews,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekTransform failed", ex); }
    }

    private RelicModel? PeekGrabBagFrontFromBag(RelicGrabBag? bag, MegaCrit.Sts2.Core.Entities.Relics.RelicRarity rarity, HashSet<string>? excludeIds = null, Func<RelicModel, bool>? filter = null)
    {
        if (bag == null) return null;
        try
        {
            var field = bag.GetType().GetField("_deques", NonPublic);
            if (field?.GetValue(bag) is not Dictionary<MegaCrit.Sts2.Core.Entities.Relics.RelicRarity, List<RelicModel>> deques)
                return null;
            var cur = rarity;
            while (cur != MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.None)
            {
                if (deques.TryGetValue(cur, out var list))
                {
                    foreach (var r in list)
                    {
                        if (excludeIds != null && excludeIds.Contains(r.Id.Entry)) continue;
                        if (filter != null && !filter(r)) continue;
                        try { if (r.IsAllowed(_runState!)) return r; }
                        catch { return r; }
                    }
                }
                cur = cur switch
                {
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Shop => MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common,
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common => MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon,
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon => MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Rare,
                    _ => MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.None,
                };
            }
        }
        catch { }
        return null;
    }

    private RelicModel? PeekGrabBagFront(Player player, MegaCrit.Sts2.Core.Entities.Relics.RelicRarity rarity, HashSet<string>? excludeIds = null, Func<RelicModel, bool>? filter = null)
    {
        return PeekGrabBagFrontFromBag(player.RelicGrabBag, rarity, excludeIds, filter);
    }

    private Dictionary<string, object?> ExportRelicPreview(RelicModel r)
    {
        var vars = new Dictionary<string, object?>();
        try { foreach (var dv in r.DynamicVars.Values) vars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
        return new Dictionary<string, object?>
        {
            ["id"] = r.Id.Entry,
            ["name"] = _loc.Relic(r.Id.Entry),
            ["rarity"] = r.Rarity.ToString(),
            ["description"] = _loc.Bilingual("relics", r.Id.Entry + ".description"),
            ["vars"] = vars.Count > 0 ? vars : null,
        };
    }

    private Dictionary<string, object?> ExportPotionPreview(PotionModel gp)
    {
        var vars = new Dictionary<string, object?>();
        try { foreach (var dv in gp.DynamicVars.Values) vars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
        return new Dictionary<string, object?>
        {
            ["id"] = gp.Id.Entry,
            ["name"] = _loc.Potion(gp.Id.Entry),
            ["rarity"] = gp.Rarity.ToString(),
            ["description"] = _loc.Bilingual("potions", gp.Id.Entry + ".description"),
            ["vars"] = vars.Count > 0 ? vars : null,
        };
    }

    private List<Dictionary<string, object?>> ExtractHoverTipSections(
        IEnumerable<IHoverTip>? tips,
        HashSet<string>? excludeCardIds = null,
        HashSet<string>? excludeRelicIds = null,
        HashSet<string>? excludePotionIds = null)
    {
        var sections = new List<Dictionary<string, object?>>();
        if (tips == null) return sections;

        var curses = new List<Dictionary<string, object?>>();
        var cards = new List<Dictionary<string, object?>>();
        var potions = new List<Dictionary<string, object?>>();
        var relics = new List<Dictionary<string, object?>>();
        var extraTips = new List<Dictionary<string, object?>>();

        var seenCards = new HashSet<string>(excludeCardIds ?? Enumerable.Empty<string>());
        var seenRelics = new HashSet<string>(excludeRelicIds ?? Enumerable.Empty<string>());
        var seenPotions = new HashSet<string>(excludePotionIds ?? Enumerable.Empty<string>());
        var seenTips = new HashSet<string>();

        IEnumerable<IHoverTip> deduped;
        try { deduped = IHoverTip.RemoveDupes(tips).ToList(); }
        catch { return sections; }

        foreach (var tip in deduped)
        {
            try
            {
                if (tip is CardHoverTip cht && cht.Card != null)
                {
                    var key = cht.Card.Id.Entry + (cht.Card.IsUpgraded ? "+" : "");
                    if (!seenCards.Add(key) || (excludeCardIds != null && excludeCardIds.Contains(cht.Card.Id.Entry)))
                        continue;
                    var preview = ExportCardPreview(cht.Card, false);
                    if (cht.Card.Type == CardType.Curse || cht.Card.Rarity == CardRarity.Curse)
                        curses.Add(preview);
                    else
                        cards.Add(preview);
                }
                else if (tip is HoverTip ht)
                {
                    if (ht.CanonicalModel is PotionModel pm)
                    {
                        if (!seenPotions.Add(pm.Id.Entry)) continue;
                        potions.Add(ExportPotionPreview(pm));
                    }
                    else if (ht.CanonicalModel is RelicModel rm)
                    {
                        if (!seenRelics.Add(rm.Id.Entry)) continue;
                        relics.Add(ExportRelicPreview(rm));
                        if (rm is SwordOfStone && seenRelics.Add("SWORD_OF_JADE"))
                        {
                            try { relics.Add(ExportRelicPreview(ModelDb.Relic<SwordOfJade>())); } catch { }
                        }
                    }
                    else if (ht.CanonicalModel is EnchantmentModel em)
                    {
                        if (!seenTips.Add("ench:" + em.Id.Entry)) continue;
                        var t = _loc.Bilingual("enchantments", em.Id.Entry + ".title");
                        var d = _loc.Bilingual("enchantments", em.Id.Entry + ".description");
                        if (string.IsNullOrEmpty(t) || t == em.Id.Entry + ".title") t = ht.Title ?? em.Id.Entry;
                        if (string.IsNullOrEmpty(d) || d == em.Id.Entry + ".description") d = ht.Description ?? "";
                        var evars = new Dictionary<string, object?>();
                        try { foreach (var dv in em.DynamicVars.Values) evars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
                        extraTips.Add(new Dictionary<string, object?> { ["title"] = "附魔「" + t + "」", ["description"] = d, ["vars"] = evars.Count > 0 ? evars : null });
                    }
                    else if (ht.CanonicalModel is AfflictionModel am)
                    {
                        if (!seenTips.Add("affl:" + am.Id.Entry)) continue;
                        var t = _loc.Bilingual("afflictions", am.Id.Entry + ".title");
                        var d = _loc.Bilingual("afflictions", am.Id.Entry + ".description");
                        if (string.IsNullOrEmpty(t) || t == am.Id.Entry + ".title") t = ht.Title ?? am.Id.Entry;
                        if (string.IsNullOrEmpty(d) || d == am.Id.Entry + ".description") d = ht.Description ?? "";
                        var avars = new Dictionary<string, object?> { ["Amount"] = am.Amount };
                        extraTips.Add(new Dictionary<string, object?> { ["title"] = "折磨「" + t + "」", ["description"] = d, ["vars"] = avars });
                    }
                    else if (!string.IsNullOrEmpty(ht.Id) && ht.Id.StartsWith("LocString with Title=", StringComparison.Ordinal))
                    {
                        // 解析 HoverTipFactory.FromEnchantment / FromAffliction 生成的 LocString 标识
                        // 形如: "LocString with Title=enchantments.GLAM.title and Description=enchantments.GLAM.description"
                        var after = ht.Id.Substring("LocString with Title=".Length);
                        var sp = after.IndexOf(' ');
                        var titleKey = sp > 0 ? after.Substring(0, sp) : after;
                        var dot1 = titleKey.IndexOf('.');
                        var dot2 = titleKey.LastIndexOf('.');
                        if (dot1 > 0 && dot2 > dot1)
                        {
                            var tbl = titleKey.Substring(0, dot1);
                            var entry = titleKey.Substring(dot1 + 1, dot2 - dot1 - 1);
                            if (tbl == "enchantments" && seenTips.Add("ench:" + entry))
                            {
                                var t = _loc.Bilingual("enchantments", entry + ".title");
                                var d = _loc.Bilingual("enchantments", entry + ".description");
                                if (string.IsNullOrEmpty(t) || t == entry + ".title") t = ht.Title ?? entry;
                                if (string.IsNullOrEmpty(d) || d == entry + ".description") d = ht.Description ?? "";
                                extraTips.Add(new Dictionary<string, object?> { ["title"] = "附魔「" + t + "」", ["description"] = d });
                            }
                            else if (tbl == "afflictions" && seenTips.Add("affl:" + entry))
                            {
                                var t = _loc.Bilingual("afflictions", entry + ".title");
                                var d = _loc.Bilingual("afflictions", entry + ".description");
                                if (string.IsNullOrEmpty(t) || t == entry + ".title") t = ht.Title ?? entry;
                                if (string.IsNullOrEmpty(d) || d == entry + ".description") d = ht.Description ?? "";
                                extraTips.Add(new Dictionary<string, object?> { ["title"] = "折磨「" + t + "」", ["description"] = d });
                            }
                        }
                    }
                }
            }
            catch { }
        }

        if (curses.Count > 0)
        {
            sections.Add(new Dictionary<string, object?>
            {
                ["kind"] = "cards",
                ["source"] = "info",
                ["label"] = curses.Count > 1 ? $"附带诅咒详情 ({curses.Count}张)" : "附带诅咒详情",
                ["cards"] = curses,
            });
        }
        if (cards.Count > 0)
        {
            sections.Add(new Dictionary<string, object?>
            {
                ["kind"] = "cards",
                ["source"] = "info",
                ["label"] = cards.Count > 1 ? $"附带卡牌详情 ({cards.Count}张)" : "附带卡牌详情",
                ["cards"] = cards,
            });
        }
        if (potions.Count > 0)
        {
            sections.Add(new Dictionary<string, object?>
            {
                ["kind"] = "potions",
                ["source"] = "info",
                ["label"] = potions.Count > 1 ? $"附带药水详情 ({potions.Count}瓶)" : "附带药水详情",
                ["potions"] = potions,
            });
        }
        if (relics.Count > 0)
        {
            sections.Add(new Dictionary<string, object?>
            {
                ["kind"] = "relics",
                ["source"] = "info",
                ["label"] = relics.Count > 1 ? $"关联遗物详情 ({relics.Count}件)" : "关联遗物详情",
                ["relics"] = relics,
            });
        }
        if (extraTips.Count > 0)
        {
            sections.Add(new Dictionary<string, object?>
            {
                ["kind"] = "tips",
                ["source"] = "info",
                ["label"] = "效果词条详情",
                ["tips"] = extraTips,
            });
        }
        return sections;
    }

    /// <summary>
    /// 无副作用查看 RelicGrabBag 队首即将出现的遗物（普通/罕见/稀有/商店 + 下一次随机奖励遗物）。
    /// </summary>
    public Dictionary<string, object?> PeekRelics()
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var byRarity = new Dictionary<string, object?>();
            foreach (var rar in new[] {
                MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common,
                MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon,
                MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Rare,
                MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Shop })
            {
                var r = PeekGrabBagFront(player, rar);
                if (r != null) byRarity[rar.ToString()] = ExportRelicPreview(r);
            }

            // 克隆 Rewards RNG 预测下一次直接奖励遗物的稀有度与具体遗物
            object? nextReward = null;
            try
            {
                var rwRng = new Rng(player.PlayerRng.Rewards.ToSerializable());
                var rolledRarity = RelicFactory.RollRarity(rwRng);
                var nextRelic = PeekGrabBagFront(player, rolledRarity);
                if (nextRelic != null) nextReward = ExportRelicPreview(nextRelic);
            }
            catch { }

            // 宝箱房精确预测：使用 RunState.Rng.TreasureRoomRelics + SharedRelicGrabBag（与 TreasureRoomRelicSynchronizer 完全一致）
            object? treasureNext = null;
            var treasureList = new List<Dictionary<string, object?>>();
            try
            {
                if (_runState.Rng?.TreasureRoomRelics != null && _runState.SharedRelicGrabBag != null)
                {
                    var trRng = new Rng(_runState.Rng.TreasureRoomRelics.ToSerializable());
                    var ex = new HashSet<string>();
                    int rounds = _runState.GameMode == GameMode.Blitz ? 2 : 1;
                    for (int ri = 0; ri < rounds; ri++)
                    {
                        var trRar = RelicFactory.RollRarity(trRng);
                        var trRelic = PeekGrabBagFrontFromBag(_runState.SharedRelicGrabBag, trRar, ex);
                        if (trRelic != null)
                        {
                            ex.Add(trRelic.Id.Entry);
                            treasureList.Add(ExportRelicPreview(trRelic));
                        }
                    }
                    if (treasureList.Count > 0) treasureNext = treasureList[0];
                }
            }
            catch { }

            return new Dictionary<string, object?>
            {
                ["type"] = "peek_relics",
                ["next_reward"] = nextReward,
                ["treasure_next"] = treasureNext,
                ["treasure_relics"] = treasureList.Count > 0 ? treasureList : null,
                ["by_rarity"] = byRarity,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekRelics failed", ex); }
    }

    /// <summary>
    /// 悬停手牌时无副作用预测该牌的确定性随机结果（抽牌/洗牌/随机发现）。
    /// </summary>
    public Dictionary<string, object?> PeekHandCard(int cardIndex)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            var pcs = player.PlayerCombatState;
            var hand = pcs?.Hand?.Cards?.ToList();
            if (pcs == null || hand == null || cardIndex < 0 || cardIndex >= hand.Count)
                return Error("Invalid hand card index");

            var card = hand[cardIndex];
            var sections = new List<Dictionary<string, object?>>();

            if (card.Id.Entry == "HIDDEN_GEM")
            {
                // Mirror v0.115.0 HiddenGem.OnPlay, preserving pile order and the live RNG.
                var draw = pcs.DrawPile.Cards.ToList();
                var eligible = draw.Where(c => !c.Keywords.Contains(CardKeyword.Unplayable)
                    && c.Type is not (CardType.Curse or CardType.Quest)
                    && c.GetEnchantedReplayCount() < 1).ToList();
                var preferred = eligible.Where(c => c.Type is CardType.Attack or CardType.Skill or CardType.Power).ToList();
                var rng = new Rng(_runState.Rng.CombatCardSelection.ToSerializable());
                var target = eligible.Count == 0 ? null : rng.NextItem(preferred.Count > 0 ? preferred : eligible);
                var zh = _loc.Lang == "zh";
                if (target == null)
                {
                    sections.Add(new() { ["kind"] = "cards", ["cards"] = Array.Empty<object>(),
                        ["label"] = zh ? "无可重放目标" : "No eligible replay target" });
                }
                else
                {
                    var position = draw.FindIndex(c => ReferenceEquals(c, target)) + 1;
                    var amount = card.DynamicVars["Replay"].IntValue;
                    sections.Add(new() {
                        ["kind"] = "cards", ["cards"] = new[] { ExportCardPreview(target) },
                        ["draw_position"] = position, ["replay_added"] = amount,
                        ["label"] = zh ? $"抽牌堆第{position}张 · 重放+{amount}" : $"Draw #{position} · Replay +{amount}"
                    });
                }
            }

            // 1. 抽牌类手牌（带 Cards 动态变量，且描述含抽/Draw）
            if (card.DynamicVars.ContainsKey("Cards"))
            {
                int n = 0;
                try { n = (int)card.DynamicVars.Cards.PreviewValue; } catch { }
                if (n <= 0) { try { n = (int)card.DynamicVars.Cards.BaseValue; } catch { } }
                var desc = _loc.Bilingual("cards", card.Id.Entry + ".description");
                bool isDraw = desc.Contains("抽") || desc.Contains("Draw", StringComparison.OrdinalIgnoreCase);
                if (n > 0 && isDraw)
                {
                    // 打出这张牌本身会腾出 1 个手牌位
                    int handCap = Math.Max(0, CardPile.MaxCardsInHand - Math.Max(0, hand.Count - 1));
                    var drawn = PredictDrawSequence(player, Math.Min(n, handCap));
                    if (drawn.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"打出后预计抽到 ({drawn.Count}张)",
                            ["cards"] = drawn.Select(c => ExportCardPreview(c)).ToList(),
                        });
                    }
                }
            }

            return new Dictionary<string, object?>
            {
                ["type"] = "peek_hand_card",
                ["card_index"] = cardIndex,
                ["supported"] = sections.Count > 0,
                ["sections"] = sections,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekHandCard failed", ex); }
    }

    private List<Dictionary<string, object?>> PredictRelicOutcome(Player player, RelicModel relic)
    {
        var sections = new List<Dictionary<string, object?>>();
        var savedRng = player.PlayerRng.ToSerializable();
        var savedOdds = player.PlayerOdds.ToSerializable();
        try
        {
            if (relic is NeowsBones)
            {
                int relicCount = 2;
                int curseCount = 1;
                try { relicCount = relic.DynamicVars["Relics"].IntValue; } catch { }
                try { curseCount = relic.DynamicVars["Curses"].IntValue; } catch { }

                var neowRelics = ModelDb.Event<Neow>().AllPossibleOptions
                    .Where(o => o.Relic != null && o.Relic.IsAllowedAtNeow(player) && o.Relic is not NeowsBones)
                    .Select(o => o.Relic!)
                    .ToList();
                neowRelics.UnstableShuffle(player.PlayerRng.NonCombatGeneration);
                var pickedRelics = neowRelics.Take(relicCount).ToList();
                if (pickedRelics.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "relics",
                        ["label"] = $"涅奥骨骰随机遗物 ({pickedRelics.Count}件)",
                        ["relics"] = pickedRelics.Select(r => ExportRelicPreview(r)).ToList(),
                    });
                }

                var availableCurses = ModelDb.CardPool<CurseCardPool>()
                    .GetUnlockedCards(player.UnlockState, player.RunState.CardMultiplayerConstraint)
                    .Where(c => c.CanBeGeneratedByModifiers)
                    .OrderBy(c => c.Id)
                    .ToList();
                var pickedCurses = new List<Dictionary<string, object?>>();
                for (int i = 0; i < curseCount && availableCurses.Count > 0; i++)
                {
                    var cm = player.PlayerRng.NonCombatGeneration.NextItem(availableCurses);
                    if (cm == null) break;
                    availableCurses.Remove(cm);
                    pickedCurses.Add(ExportCardPreview(cm, false));
                }
                if (pickedCurses.Count > 0)
                {
                    bool rngShifted = pickedRelics.Any(r => r is PhialHolster or Kaleidoscope);
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = rngShifted
                            ? $"附带随机诅咒 ({pickedCurses.Count}张 · 先领消耗同RNG的遗物时可能变化)"
                            : $"附带随机诅咒 ({pickedCurses.Count}张)",
                        ["cards"] = pickedCurses,
                    });
                }

                // 同时展开抽到的涅奥遗物自身附带的诅咒/专属牌/药水/附魔详情
                var rolledTips = pickedRelics.SelectMany(r => r.HoverTipsExcludingRelic);
                var exCards = new HashSet<string>(pickedCurses.Select(d => d["id"]?.ToString() ?? ""));
                var exRelics = new HashSet<string>(pickedRelics.Select(r => r.Id.Entry));
                sections.AddRange(ExtractHoverTipSections(rolledTips, exCards, exRelics));
                return sections;
            }

            if (relic is LostCoffer)
            {
                var rName = _loc.Relic(relic.Id.Entry);
                var options = new CardCreationOptions(
                    new[] { player.Character.CardPool },
                    CardCreationSource.Other,
                    CardRarityOddsType.RegularEncounter);
                var cards = CardFactory.CreateForReward(player, 3, options).Select(r => r.Card).ToList();
                if (cards.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = $"{rName}可选牌 ({cards.Count}选1)",
                        ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                    });
                }
                // PotionReward.Populate() 在 CardReward 之后使用同一个 PlayerRng.Rewards
                var gp = PotionFactory.CreateRandomPotionOutOfCombat(player, player.PlayerRng.Rewards);
                if (gp != null)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "potions",
                        ["label"] = $"{rName}附带药水",
                        ["potions"] = new List<Dictionary<string, object?>> { ExportPotionPreview(gp) },
                    });
                }
                return sections;
            }

            if (relic is Kaleidoscope)
            {
                int packs = 2;
                try { packs = relic.DynamicVars.Cards.IntValue; } catch { }
                for (int pi = 0; pi < packs; pi++)
                {
                    var pools = player.UnlockState.CharacterCardPools
                        .Where(p => p != player.Character.CardPool)
                        .ToList()
                        .StableShuffle(player.PlayerRng.NonCombatGeneration)
                        .Take(3);
                    var cards = new List<CardModel>();
                    foreach (var pool in pools)
                    {
                        var options = new CardCreationOptions(
                            new[] { pool },
                            CardCreationSource.Other,
                            CardRarityOddsType.RegularEncounter).WithFlags(CardCreationFlags.NoCardPoolModifications);
                        var created = CardFactory.CreateForReward(player, 1, options).FirstOrDefault()?.Card;
                        if (created != null) cards.Add(created);
                    }
                    if (cards.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"万花筒 · 第 {pi + 1} 组跨职业牌",
                            ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                        });
                    }
                }
                return sections;
            }

            if (relic is LeafyPoultice)
            {
                var trRng = new Rng(player.PlayerRng.Transformations.ToSerializable());
                var basics = player.Deck?.Cards?.Where(c => c != null && c.Rarity == CardRarity.Basic).ToList()
                    ?? new List<CardModel>();
                var strike = basics.FirstOrDefault(c => c.Tags.Contains(CardTag.Strike));
                var defend = basics.FirstOrDefault(c => c.Tags.Contains(CardTag.Defend));
                var pairs = new List<Dictionary<string, object?>>();
                if (strike != null)
                {
                    var dst = PredictSingleTransform(strike, trRng);
                    if (dst != null) pairs.Add(new Dictionary<string, object?> { ["src"] = ExportCardPreview(strike, false), ["dst"] = dst });
                }
                if (defend != null)
                {
                    var dst = PredictSingleTransform(defend, trRng);
                    if (dst != null) pairs.Add(new Dictionary<string, object?> { ["src"] = ExportCardPreview(defend, false), ["dst"] = dst });
                }
                if (pairs.Count > 0)
                {
                    var rName = _loc.Relic(relic.Id.Entry);
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "transforms",
                        ["label"] = $"{rName}变化结果 ({pairs.Count}张)",
                        ["pairs"] = pairs,
                    });
                }
                return sections;
            }

            if (relic is PhialHolster)
            {
                int n = 2;
                try { n = relic.DynamicVars["Potions"].IntValue; } catch { }
                var rngCopy = new Rng(player.PlayerRng.NonCombatGeneration.ToSerializable());
                var pots = PotionFactory.CreateRandomPotionsOutOfCombat(player, n, rngCopy).ToList();
                if (pots.Count > 0)
                {
                    var rName = _loc.Relic(relic.Id.Entry);
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "potions",
                        ["label"] = $"{rName}获得药水 ({pots.Count}瓶)",
                        ["potions"] = pots.Select(gp => ExportPotionPreview(gp)).ToList(),
                    });
                }
                return sections;
            }

            if (relic is LargeCapsule or SmallCapsule or ToyBox)
            {
                int n = relic is SmallCapsule ? 1 : (relic is ToyBox ? 5 : 2);
                try { if (relic.DynamicVars.ContainsKey("Relics")) n = relic.DynamicVars["Relics"].IntValue; } catch { }
                var relics = new List<Dictionary<string, object?>>();
                var ex = new HashSet<string>();
                var rwRng = new Rng(player.PlayerRng.Rewards.ToSerializable());
                for (int ri = 0; ri < n; ri++)
                {
                    var rar = RelicFactory.RollRarity(rwRng);
                    var r = PeekGrabBagFront(player, rar, ex);
                    if (r != null) { ex.Add(r.Id.Entry); relics.Add(ExportRelicPreview(r)); }
                }
                if (relics.Count > 0)
                {
                    var rName = _loc.Relic(relic.Id.Entry);
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "relics",
                        ["label"] = relics.Count > 1 ? $"{rName}预计依次获得 {relics.Count} 件遗物" : $"{rName}预计获得遗物",
                        ["relics"] = relics,
                    });
                }
                return sections;
            }

            if (relic is GlassEye)
            {
                var rarities = new[] { CardRarity.Common, CardRarity.Common, CardRarity.Uncommon, CardRarity.Uncommon, CardRarity.Rare };
                var rarCn = new Dictionary<CardRarity, string> { [CardRarity.Common] = "普通", [CardRarity.Uncommon] = "罕见", [CardRarity.Rare] = "稀有" };
                for (int pi = 0; pi < rarities.Length; pi++)
                {
                    var rar = rarities[pi];
                    var options = CardCreationOptions.ForNonCombatWithUniformOdds(
                        new[] { player.Character.CardPool },
                        c => c.Rarity == rar).WithFlags(CardCreationFlags.NoRarityModification);
                    var cards = CardFactory.CreateForReward(player, 3, options).Select(r => r.Card).ToList();
                    if (cards.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"玻璃眼 · 第 {pi + 1} 组 ({rarCn[rar]})",
                            ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                        });
                    }
                }
                return sections;
            }

            if (relic is SandCastle or WarHammer or FragrantMushroom or Whetstone or WarPaint)
            {
                int n = relic is SandCastle ? 6 : (relic is WarHammer ? 4 : (relic is FragrantMushroom ? 3 : 2));
                try { if (relic.DynamicVars.ContainsKey("Cards")) n = relic.DynamicVars.Cards.IntValue; } catch { }
                IEnumerable<CardModel> pool = player.Deck?.Cards?.Where(c => c != null && c.IsUpgradable) ?? Enumerable.Empty<CardModel>();
                if (relic is Whetstone) pool = pool.Where(c => c.Type == CardType.Attack);
                else if (relic is WarPaint) pool = pool.Where(c => c.Type == CardType.Skill);
                var picked = pool.ToList()
                    .StableShuffle(player.PlayerRng.NonCombatGeneration)
                    .Take(n)
                    .ToList();
                if (picked.Count > 0)
                {
                    var rName = _loc.Relic(relic.Id.Entry);
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = $"{rName}预计随机升级 ({picked.Count}张)",
                        ["cards"] = picked.Select(c => ExportCardPreview(c, false)).ToList(),
                    });
                }
                return sections;
            }

            if (relic is DustyTome dt)
            {
                try
                {
                    if (dt.AncientCard != null && dt.AncientCard != ModelId.none)
                    {
                        var ac = ModelDb.GetByIdOrNull<CardModel>(dt.AncientCard)?.ToMutable();
                        if (ac != null)
                        {
                            ac.UpgradeInternal();
                            ac.FinalizeUpgradeInternal();
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "cards",
                                ["source"] = "info",
                                ["label"] = "尘封典籍附带先古牌",
                                ["cards"] = new List<Dictionary<string, object?>> { ExportCardPreview(ac, false) },
                            });
                            return sections;
                        }
                    }
                }
                catch { }
            }

            if (relic is BeautifulBracelet)
            {
                int n = 3;
                try { n = relic.DynamicVars.Cards.IntValue; } catch { }
                var swift = ModelDb.Enchantment<MegaCrit.Sts2.Core.Models.Enchantments.Swift>();
                var picked = (player.Deck?.Cards?.Where(c => c != null && swift.CanEnchant(c)).ToList() ?? new List<CardModel>())
                    .TakeRandom(n, player.PlayerRng.NonCombatGeneration)
                    .ToList();
                if (picked.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = $"美丽手镯预计随机附魔 ({picked.Count}张)",
                        ["cards"] = picked.Select(c => ExportCardPreview(c, false)).ToList(),
                    });
                }
                return sections;
            }

            if (relic is LeadPaperweight)
            {
                var options = new CardCreationOptions(
                    new[] { ModelDb.CardPool<ColorlessCardPool>() },
                    CardCreationSource.Other,
                    CardRarityOddsType.RegularEncounter);
                var cards = CardFactory.CreateForReward(player, 2, options).Select(c => c.Card).ToList();
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "cards",
                    ["label"] = $"铅镇可选无色牌 ({cards.Count}选1)",
                    ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                });
                return sections;
            }

            if (relic is ScrollBoxes)
            {
                var rwRng = new Rng(savedRng.Rngs[MegaCrit.Sts2.Core.Entities.Rngs.PlayerRngType.Rewards]);
                var bundles = ScrollBoxes.GenerateRandomBundles(player, rwRng);
                for (int bi = 0; bi < bundles.Count; bi++)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = $"卷轴箱 · 卡包 {bi + 1}",
                        ["cards"] = bundles[bi].Select(c => ExportCardPreview(c, false)).ToList(),
                    });
                }
                return sections;
            }

            if (relic is ArcaneScroll)
            {
                int n = 1;
                try { n = relic.DynamicVars.Cards.IntValue; } catch { }
                var options = new CardCreationOptions(
                    new[] { player.Character.CardPool },
                    CardCreationSource.Other,
                    CardRarityOddsType.Uniform,
                    c => c.Rarity == CardRarity.Rare).WithFlags(CardCreationFlags.NoUpgradeRoll);
                var cards = CardFactory.CreateForReward(player, n, options).Select(r => r.Card).ToList();
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "cards",
                    ["label"] = "预计获得稀有牌",
                    ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                });
                return sections;
            }

            if (relic is HeftyTablet)
            {
                int n = 3;
                try { n = relic.DynamicVars.Cards.IntValue; } catch { }
                var options = new CardCreationOptions(
                    new[] { player.Character.CardPool },
                    CardCreationSource.Other,
                    CardRarityOddsType.Uniform,
                    c => c.Rarity == CardRarity.Rare).WithFlags(CardCreationFlags.NoUpgradeRoll);
                var cards = CardFactory.CreateForReward(player, n, options).Select(r => r.Card).ToList();
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "cards",
                    ["label"] = $"沉重石板稀有牌 ({cards.Count}选1)",
                    ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                });
                return sections;
            }

            if (relic is SeaGlass sg)
            {
                int each = 3;
                try { each = Math.Max(1, relic.DynamicVars.Cards.IntValue / 3); } catch { }
                CharacterModel? sgChar = null;
                try
                {
                    if (sg.CharacterId != null)
                        sgChar = ModelDb.GetByIdOrNull<CharacterModel>(sg.CharacterId);
                }
                catch { }
                CardPoolModel pool = (sgChar ?? player.Character).CardPool;
                var o1 = CardCreationOptions.ForNonCombatWithUniformOdds(new[] { pool }, c => c.Rarity == CardRarity.Common)
                    .WithFlags(CardCreationFlags.NoRarityModification | CardCreationFlags.NoCardPoolModifications);
                var o2 = CardCreationOptions.ForNonCombatWithUniformOdds(new[] { pool }, c => c.Rarity == CardRarity.Uncommon)
                    .WithFlags(CardCreationFlags.NoRarityModification | CardCreationFlags.NoCardPoolModifications);
                var o3 = CardCreationOptions.ForNonCombatWithUniformOdds(new[] { pool }, c => c.Rarity == CardRarity.Rare)
                    .WithFlags(CardCreationFlags.NoRarityModification | CardCreationFlags.NoCardPoolModifications);
                var all = CardFactory.CreateForReward(player, each, o1)
                    .Concat(CardFactory.CreateForReward(player, each, o2))
                    .Concat(CardFactory.CreateForReward(player, each, o3))
                    .Select(r => r.Card).ToList();
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "cards",
                    ["label"] = $"海玻璃候选牌 ({all.Count}张)",
                    ["cards"] = all.Select(c => ExportCardPreview(c, false)).ToList(),
                });
                return sections;
            }

            if (relic is Orrery)
            {
                int packs = 5;
                try { packs = relic.DynamicVars.Cards.IntValue; } catch { }
                var options = new CardCreationOptions(
                    new[] { player.Character.CardPool },
                    CardCreationSource.Other,
                    CardRarityOddsType.RegularEncounter);
                for (int pi = 0; pi < packs; pi++)
                {
                    var cards = CardFactory.CreateForReward(player, 3, options).Select(r => r.Card).ToList();
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "cards",
                        ["label"] = $"星象仪 · 第 {pi + 1} 组",
                        ["cards"] = cards.Select(c => ExportCardPreview(c, false)).ToList(),
                    });
                }
                return sections;
            }

            if (relic is PandorasBox)
            {
                var trRng = new Rng(player.PlayerRng.Transformations.ToSerializable());
                var basics = player.Deck?.Cards?.Where(c => c != null && c.IsBasicStrikeOrDefend && c.IsRemovable).ToList()
                    ?? new List<CardModel>();
                var pairs = new List<Dictionary<string, object?>>();
                foreach (var c in basics)
                {
                    var dst = PredictSingleTransform(c, trRng);
                    if (dst != null)
                        pairs.Add(new Dictionary<string, object?> { ["src"] = ExportCardPreview(c, false), ["dst"] = dst });
                }
                if (pairs.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "transforms",
                        ["label"] = $"潘多拉魔盒全部变化 ({pairs.Count}张)",
                        ["pairs"] = pairs,
                    });
                }
                return sections;
            }

            if (relic is CallingBell)
            {
                var relics = new List<Dictionary<string, object?>>();
                var ex = new HashSet<string>();
                foreach (var rar in new[] {
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common,
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon,
                    MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Rare })
                {
                    var r = PeekGrabBagFront(player, rar, ex);
                    if (r != null) { ex.Add(r.Id.Entry); relics.Add(ExportRelicPreview(r)); }
                }
                if (relics.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "relics",
                        ["label"] = "呼唤铃 3 件遗物",
                        ["relics"] = relics,
                    });
                }
                return sections;
            }

            if (relic is AlchemicalCoffer)
            {
                int n = 2;
                try { n = relic.DynamicVars["PotionSlots"].IntValue; } catch { }
                var rngCopy = new Rng(player.PlayerRng.NonCombatGeneration.ToSerializable());
                var pots = PotionFactory.CreateRandomPotionsOutOfCombat(player, n, rngCopy).ToList();
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "potions",
                    ["label"] = $"炼金药箱获得药水 ({pots.Count}瓶)",
                    ["potions"] = pots.Select(gp => ExportPotionPreview(gp)).ToList(),
                });
                return sections;
            }

            if (relic is Cauldron)
            {
                int n = 5;
                try { n = relic.DynamicVars["Potions"].IntValue; } catch { }
                var rngCopy = new Rng(player.PlayerRng.NonCombatGeneration.ToSerializable());
                var pots = new List<Dictionary<string, object?>>();
                for (int i = 0; i < n; i++)
                {
                    var gp = PotionFactory.CreateRandomPotionOutOfCombat(player, rngCopy);
                    pots.Add(ExportPotionPreview(gp));
                }
                sections.Add(new Dictionary<string, object?>
                {
                    ["kind"] = "potions",
                    ["label"] = $"大锅预计药水 ({pots.Count}瓶)",
                    ["potions"] = pots,
                });
                return sections;
            }
        }
        catch { }
        finally
        {
            try { player.PlayerRng.LoadFromSerializable(savedRng); } catch { }
            try { player.PlayerOdds.LoadFromSerializable(savedOdds); } catch { }
        }
        return sections;
    }

    public Dictionary<string, object?> PeekShopRelic(int relicIndex)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            if (_runState.CurrentRoom is not MerchantRoom)
                return new Dictionary<string, object?> { ["type"] = "peek_shop_relic", ["supported"] = false };
            var player = _runState.Players[0];
            var entries = RunManager.Instance.MerchantSynchronizer.GetLocalInventory().RelicEntries;
            if (relicIndex < 0 || relicIndex >= entries.Count || entries[relicIndex].Model == null)
                return new Dictionary<string, object?> { ["type"] = "peek_shop_relic", ["supported"] = false };
            var relicModel = entries[relicIndex].Model!;
            var sections = PredictRelicOutcome(player, relicModel);
            var tipSecs = ExtractHoverTipSections(relicModel.HoverTipsExcludingRelic, null, new HashSet<string> { relicModel.Id.Entry });
            sections.AddRange(tipSecs);
            return new Dictionary<string, object?>
            {
                ["type"] = "peek_shop_relic",
                ["relic_index"] = relicIndex,
                ["supported"] = sections.Count > 0,
                ["sections"] = sections,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekShopRelic failed", ex); }
    }

    /// <summary>
    /// 悬停事件/涅奥选项时，无副作用预测其中确定性的选牌/卡包/变化牌/随机遗物/随机药水结果。
    /// </summary>
    public Dictionary<string, object?> PeekEventOption(int optionIndex)
    {
        try
        {
            if (_runState == null) return Error("No run in progress");
            var player = _runState.Players[0];
            if (_runState.CurrentRoom is not EventRoom eventRoom)
                return new Dictionary<string, object?> { ["type"] = "peek_event", ["supported"] = false };

            var ev = eventRoom.LocalMutableEvent;
            var opts = ev?.CurrentOptions?.ToList();
            if (opts == null || optionIndex < 0 || optionIndex >= opts.Count)
                return new Dictionary<string, object?> { ["type"] = "peek_event", ["supported"] = false };

            var opt = opts[optionIndex];
            string title = "", desc = "";
            try
            {
                if (opt.Title != null)
                    title = _loc.Bilingual(opt.Title.LocTable, opt.Title.LocEntryKey);
            }
            catch { }
            try
            {
                if (opt.Description != null)
                    desc = _loc.Bilingual(opt.Description.LocTable, opt.Description.LocEntryKey);
            }
            catch { }
            if (opt.Relic != null)
            {
                try
                {
                    var rDesc = _loc.Bilingual("relics", opt.Relic.Id.Entry + ".description");
                    if (!string.IsNullOrEmpty(rDesc)) desc += " " + rDesc;
                }
                catch { }
            }
            var text = title + " " + desc + " " + (opt.TextKey ?? "");
            var sections = new List<Dictionary<string, object?>>();

            // 收集事件选项与关联遗物的所有 HoverTips（诅咒/专属卡牌/固定药水/附魔详情）
            var allHoverTips = new List<IHoverTip>();
            try { if (opt.HoverTips != null) allHoverTips.AddRange(opt.HoverTips); } catch { }
            try { if (opt.Relic != null) allHoverTips.AddRange(opt.Relic.HoverTipsExcludingRelic); } catch { }
            var excludeRelicIds = new HashSet<string>();
            if (opt.Relic != null) excludeRelicIds.Add(opt.Relic.Id.Entry);
            var tipSections = ExtractHoverTipSections(allHoverTips, null, excludeRelicIds);

            bool hasFixedPotionTip = tipSections.Any(s => s["kind"]?.ToString() == "potions");
            bool hasFixedRelicTip = tipSections.Any(s => s["kind"]?.ToString() == "relics");

            // 0. 精确遗物专属预测（涅奥骨骰、遗失宝匣、万花筒、草药敷剂、药瓶套、大小扭蛋、玩具箱、玻璃眼、沙堡、美丽手镯、铅镇、卷轴箱、奥术卷轴、沉重石板、海玻璃、星象仪、潘多拉魔盒、呼唤铃、炼金药箱、大锅）
            bool relicHandled = false;
            if (opt.Relic != null)
            {
                var relicSecs = PredictRelicOutcome(player, opt.Relic);
                if (relicSecs.Count > 0)
                {
                    sections.AddRange(relicSecs);
                    relicHandled = true;
                }
            }

            // 0.5 特殊池事件精确预测（垃圾堆、玩偶室、旺购百货、战史学家付袭等）
            if (!relicHandled && !opt.IsLocked && ev != null)
            {
                var tk = opt.TextKey ?? "";
                if (ev is TrashHeap && ev.Rng != null)
                {
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    if (tk.EndsWith(".DIVE_IN", StringComparison.Ordinal))
                    {
                        var pool = new RelicModel[] {
                            ModelDb.Relic<DarkstonePeriapt>(),
                            ModelDb.Relic<DreamCatcher>(),
                            ModelDb.Relic<HandDrill>(),
                            ModelDb.Relic<MawBank>(),
                            ModelDb.Relic<TheBoot>(),
                        };
                        var picked = rngCopy.NextItem(pool);
                        if (picked != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "relics",
                                ["label"] = "预计获得旧日遗物",
                                ["relics"] = new List<Dictionary<string, object?>> { ExportRelicPreview(picked) },
                            });
                            relicHandled = true;
                        }
                    }
                    else if (tk.EndsWith(".GRAB", StringComparison.Ordinal))
                    {
                        var pool = new CardModel[] {
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Caltrops>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Clash>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Distraction>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.DualWield>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Entrench>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.HelloWorld>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Outmaneuver>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Rebound>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.RipAndTear>(),
                            ModelDb.Card<MegaCrit.Sts2.Core.Models.Cards.Stack>(),
                        };
                        var picked = rngCopy.NextItem(pool);
                        if (picked != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "cards",
                                ["label"] = "预计获得旧日卡牌",
                                ["cards"] = new List<Dictionary<string, object?>> { ExportCardPreview(picked, false) },
                            });
                            relicHandled = true;
                        }
                    }
                }
                else if (ev is DollRoom && ev.Rng != null)
                {
                    var dolls = new RelicModel[] {
                        ModelDb.Relic<DaughterOfTheWind>(),
                        ModelDb.Relic<MrStruggles>(),
                        ModelDb.Relic<BingBong>(),
                    };
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    if (tk.EndsWith(".RANDOM", StringComparison.Ordinal))
                    {
                        var picked = rngCopy.NextItem(dolls);
                        if (picked != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "relics",
                                ["label"] = "预计随机获得玩偶遗物",
                                ["relics"] = new List<Dictionary<string, object?>> { ExportRelicPreview(picked) },
                            });
                            relicHandled = true;
                        }
                    }
                    else if (tk.EndsWith(".TAKE_SOME_TIME", StringComparison.Ordinal))
                    {
                        var picked = dolls.ToList().StableShuffle(rngCopy).Take(2).Select(ExportRelicPreview).ToList();
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "relics",
                            ["label"] = "预计供2选1的玩偶遗物",
                            ["relics"] = picked,
                        });
                        relicHandled = true;
                    }
                    else if (tk.EndsWith(".EXAMINE", StringComparison.Ordinal))
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "relics",
                            ["source"] = "info",
                            ["label"] = "可供3选1的全部玩偶遗物",
                            ["relics"] = dolls.Select(ExportRelicPreview).ToList(),
                        });
                        relicHandled = true;
                    }
                }
                else if (ev is WelcomeToWongos)
                {
                    if (tk.EndsWith(".BARGAIN_BIN", StringComparison.Ordinal))
                    {
                        var r = PeekGrabBagFront(player, MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common, null, x => x.IsAllowedInShops);
                        if (r != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "relics",
                                ["label"] = "预计获得商店普通遗物",
                                ["relics"] = new List<Dictionary<string, object?>> { ExportRelicPreview(r) },
                            });
                            relicHandled = true;
                        }
                    }
                    else if (tk.EndsWith(".MYSTERY_BOX", StringComparison.Ordinal))
                    {
                        try
                        {
                            var ticket = ModelDb.Relic<WongosMysteryTicket>();
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "relics",
                                ["source"] = "info",
                                ["label"] = "关联遗物详情",
                                ["relics"] = new List<Dictionary<string, object?>> { ExportRelicPreview(ticket) },
                            });
                            relicHandled = true;
                        }
                        catch { }
                    }
                }
                else if (ev is Reflections && ev.Rng != null && tk.EndsWith(".TOUCH_A_MIRROR", StringComparison.Ordinal))
                {
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    var deckCards = player.Deck?.Cards?.Where(c => c != null).ToList() ?? new List<CardModel>();
                    var upgradedList = deckCards.Where(c => c.IsUpgraded).ToList();
                    var downgraded = new List<CardModel>();
                    for (int di = 0; di < 2 && upgradedList.Count > 0; di++)
                    {
                        var pick = rngCopy.NextItem(upgradedList);
                        if (pick == null) break;
                        upgradedList.Remove(pick);
                        downgraded.Add(pick);
                    }
                    var downgradedSet = new HashSet<CardModel>(downgraded);
                    var upgradableList = deckCards.Where(c => c.IsUpgradable || downgradedSet.Contains(c)).ToList();
                    var willUpgrade = new List<CardModel>();
                    for (int ui = 0; ui < 4 && upgradableList.Count > 0; ui++)
                    {
                        var pick = rngCopy.NextItem(upgradableList);
                        if (pick == null) break;
                        upgradableList.Remove(pick);
                        willUpgrade.Add(pick);
                    }
                    if (downgraded.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"预计随机降级 ({downgraded.Count}张)",
                            ["cards"] = downgraded.Select(c => ExportCardPreview(c, false)).ToList(),
                        });
                    }
                    if (willUpgrade.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"预计随机升级 ({willUpgrade.Count}张)",
                            ["cards"] = willUpgrade.Select(c => ExportCardPreview(c, false)).ToList(),
                        });
                    }
                    relicHandled = true;
                }
                else if (ev is TabletOfTruth && ev.Rng != null && tk.Contains("DECIPHER", StringComparison.Ordinal))
                {
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    var upgradableList = player.Deck?.Cards?.Where(c => c != null && c.IsUpgradable).ToList() ?? new List<CardModel>();
                    int curDecipher = 0;
                    try
                    {
                        var df = typeof(TabletOfTruth).GetField("_decipherCount", NonPublic);
                        if (df?.GetValue(ev) is int iv) curDecipher = iv;
                    }
                    catch { }
                    if (curDecipher >= 3)
                    {
                        if (upgradableList.Count > 0)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "cards",
                                ["source"] = "info",
                                ["label"] = $"将升级牌组中全部可升级牌 ({upgradableList.Count}张)",
                                ["cards"] = upgradableList.Take(12).Select(c => ExportCardPreview(c, false)).ToList(),
                            });
                        }
                    }
                    else if (upgradableList.Count > 0)
                    {
                        var pick = rngCopy.NextItem(upgradableList);
                        if (pick != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "cards",
                                ["label"] = "预计随机升级 (1张)",
                                ["cards"] = new List<Dictionary<string, object?>> { ExportCardPreview(pick, false) },
                            });
                        }
                    }
                    relicHandled = true;
                }
                else if (ev is BattlewornDummy && ev.Rng != null && tk.EndsWith(".SETTING_2", StringComparison.Ordinal))
                {
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    var picked = (player.Deck?.Cards?.Where(c => c != null && c.IsUpgradable).ToList() ?? new List<CardModel>())
                        .StableShuffle(rngCopy)
                        .Take(2)
                        .ToList();
                    if (picked.Count > 0)
                    {
                        sections.Add(new Dictionary<string, object?>
                        {
                            ["kind"] = "cards",
                            ["label"] = $"胜利后预计随机升级 ({picked.Count}张)",
                            ["cards"] = picked.Select(c => ExportCardPreview(c, false)).ToList(),
                        });
                        relicHandled = true;
                    }
                }
                else if (ev is EndlessConveyor && ev.Rng != null)
                {
                    var rngCopy = new Rng(ev.Rng.ToSerializable());
                    if (tk.EndsWith(".OBSERVE_CHEF", StringComparison.Ordinal))
                    {
                        var upgradableList = player.Deck?.Cards?.Where(c => c != null && c.IsUpgradable).ToList() ?? new List<CardModel>();
                        var pick = upgradableList.Count > 0 ? rngCopy.NextItem(upgradableList) : null;
                        if (pick != null)
                        {
                            sections.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "cards",
                                ["label"] = "预计随机升级 (1张)",
                                ["cards"] = new List<Dictionary<string, object?>> { ExportCardPreview(pick, false) },
                            });
                            relicHandled = true;
                        }
                    }
                    else if (tk.EndsWith(".GRAB_CURRENT_DISH", StringComparison.Ordinal))
                    {
                        string? dishId = null;
                        try
                        {
                            var cf = typeof(EndlessConveyor).GetField("_currentDish", NonPublic);
                            var dishObj = cf?.GetValue(ev);
                            var idf = dishObj?.GetType().GetField("id", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                            dishId = idf?.GetValue(dishObj)?.ToString();
                        }
                        catch { }
                        if (dishId == "SPICY_SNAPPY")
                        {
                            var upgradableList = player.Deck?.Cards?.Where(c => c != null && c.IsUpgradable).ToList() ?? new List<CardModel>();
                            var pick = upgradableList.Count > 0 ? rngCopy.NextItem(upgradableList) : null;
                            if (pick != null)
                            {
                                sections.Add(new Dictionary<string, object?>
                                {
                                    ["kind"] = "cards",
                                    ["label"] = "预计随机升级 (1张)",
                                    ["cards"] = new List<Dictionary<string, object?>> { ExportCardPreview(pick, false) },
                                });
                                relicHandled = true;
                            }
                        }
                    }
                }
                else if (ev is WoodCarvings && (tk.EndsWith(".BIRD", StringComparison.Ordinal) || tk.EndsWith(".TORIC", StringComparison.Ordinal)))
                {
                    // 木雕的鸟/圆环是固定变化为啄击/坚韧之环，不走随机变化，避免误触发下方随机变化预览
                    relicHandled = true;
                }
            }

            int GetOptionIntVar(string key, int fallback = 0)
            {
                try
                {
                    if (opt.Relic != null && opt.Relic.DynamicVars.ContainsKey(key))
                        return (int)opt.Relic.DynamicVars[key].BaseValue;
                }
                catch { }
                try
                {
                    var vars = opt.Description?.Variables;
                    if (vars != null && vars.TryGetValue(key, out var v) && v != null)
                    {
                        if (v is MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar dv) return (int)dv.BaseValue;
                        return Convert.ToInt32(v);
                    }
                }
                catch { }
                return fallback;
            }

            // 1. 变化牌预览（变化 / Transform — 事件用 ev.Rng，遗物用 PlayerRng.Transformations）
            if (!relicHandled && (text.Contains("变化") || text.Contains("Transform", StringComparison.OrdinalIgnoreCase)))
            {
                int trCount = GetOptionIntVar("Cards", 0);
                if (trCount <= 0)
                {
                    if (text.Contains("3张") || text.Contains("三张") || text.Contains("3 ")) trCount = 3;
                    else if (text.Contains("2张") || text.Contains("两张") || text.Contains("二张") || text.Contains("2 ")) trCount = 2;
                    else trCount = 1;
                }
                var deck = player.Deck?.Cards?.Where(c => c != null && c.IsTransformable).ToList() ?? new List<CardModel>();
                var seenIds = new HashSet<string>();
                var pairs = new List<Dictionary<string, object?>>();
                var baseTr = CloneActiveTransformRng(player).ToSerializable();
                foreach (var c in deck)
                {
                    if (!seenIds.Add(c.Id.Entry + (c.IsUpgraded ? "+" : ""))) continue;
                    var dst = PredictSingleTransform(c, new Rng(baseTr));
                    if (dst != null)
                    {
                        pairs.Add(new Dictionary<string, object?>
                        {
                            ["src"] = ExportCardPreview(c, false),
                            ["dst"] = dst,
                        });
                    }
                    if (pairs.Count >= 10) break;
                }
                if (pairs.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "transforms",
                        ["label"] = trCount > 1 ? $"若变化 {trCount} 张牌（首张直接变化预测）" : "若变化牌（直接变化预测）",
                        ["pairs"] = pairs,
                    });
                }
            }

            // 2. 随机遗物预览（排除固定遗物 HoverTip 及延迟触发遗物如熔岩石，支持多件遗物，并按事件精确区分 ev.Rng 与 Rewards RNG）
            bool hasGainRelicWord = text.Contains("获得") || text.Contains("获取") || text.Contains("随机") ||
                text.Contains("Obtain", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("Gain", StringComparison.OrdinalIgnoreCase) ||
                text.Contains("Random", StringComparison.OrdinalIgnoreCase);
            if (!relicHandled &&
                !opt.IsLocked &&
                opt.Relic is not LavaRock &&
                (text.Contains("遗物") || text.Contains("Relic", StringComparison.OrdinalIgnoreCase)) &&
                hasGainRelicWord &&
                (!hasFixedRelicTip || text.Contains("随机") || text.Contains("Random", StringComparison.OrdinalIgnoreCase)))
            {
                int relicCount = GetOptionIntVar("Relics", 0);
                if (relicCount <= 0)
                {
                    if (text.Contains("3件") || text.Contains("3个") || text.Contains("三件") || text.Contains("三个")) relicCount = 3;
                    else if (text.Contains("2件") || text.Contains("2个") || text.Contains("两件") || text.Contains("两个") ||
                             text.Contains("2 random", StringComparison.OrdinalIgnoreCase)) relicCount = 2;
                    else relicCount = 1;
                }
                relicCount = Math.Max(1, Math.Min(5, relicCount));

                MegaCrit.Sts2.Core.Entities.Relics.RelicRarity? fixedRarity = null;
                if (text.Contains("普通") || text.Contains("Common", StringComparison.OrdinalIgnoreCase))
                    fixedRarity = MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common;
                else if (text.Contains("罕见") || text.Contains("Uncommon", StringComparison.OrdinalIgnoreCase))
                    fixedRarity = MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon;
                else if (text.Contains("稀有") || text.Contains("Rare", StringComparison.OrdinalIgnoreCase))
                    fixedRarity = MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Rare;
                else if (text.Contains("商店") || text.Contains("Shop", StringComparison.OrdinalIgnoreCase))
                    fixedRarity = MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Shop;

                bool usesEventRng = ev is ThisOrThat or Trial or WaterfallOfObviousSecrets or RoundTeaParty
                    or BattlewornDummy or LuminousChoir or UnrestSite or RanwidTheElder;

                var relics = new List<Dictionary<string, object?>>();
                var excludeIds = new HashSet<string>();
                var rwRng = (usesEventRng && ev?.Rng != null)
                    ? new Rng(ev.Rng.ToSerializable())
                    : new Rng(player.PlayerRng.Rewards.ToSerializable());
                for (int ri = 0; ri < relicCount; ri++)
                {
                    var rar = fixedRarity ?? RelicFactory.RollRarity(rwRng);
                    var r = PeekGrabBagFront(player, rar, excludeIds);
                    if (r != null)
                    {
                        excludeIds.Add(r.Id.Entry);
                        relics.Add(ExportRelicPreview(r));
                    }
                }
                if (relics.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "relics",
                        ["label"] = relics.Count > 1 ? $"预计依次获得 {relics.Count} 件遗物" : "遗物池队首预测",
                        ["relics"] = relics,
                    });
                }
            }

            // 3. 随机药水预览（排除固定药水如涅奥的献祭·龙涎香）
            if (!relicHandled &&
                (text.Contains("药水") || text.Contains("Potion", StringComparison.OrdinalIgnoreCase)) &&
                (!hasFixedPotionTip || text.Contains("随机") || text.Contains("填满") ||
                 text.Contains("Random", StringComparison.OrdinalIgnoreCase) || text.Contains("Fill", StringComparison.OrdinalIgnoreCase)) &&
                (text.Contains("获得") || text.Contains("随机") || text.Contains("填满") ||
                 text.Contains("Obtain", StringComparison.OrdinalIgnoreCase) || text.Contains("Random", StringComparison.OrdinalIgnoreCase) || text.Contains("Fill", StringComparison.OrdinalIgnoreCase)))
            {
                int openSlots = Math.Max(1, player.MaxPotionCount - (player.Potions?.Count(x => x != null) ?? 0));
                int count = GetOptionIntVar("Potions", 0);
                if (count <= 0)
                {
                    if (text.Contains("填满") || text.Contains("所有") || text.Contains("Fill", StringComparison.OrdinalIgnoreCase)) count = openSlots;
                    else if (text.Contains("3") || text.Contains("三")) count = 3;
                    else if (text.Contains("2") || text.Contains("两") || text.Contains("二")) count = 2;
                    else count = 1;
                }
                int open = Math.Max(1, Math.Min(count, openSlots));
                var rngCopy = new Rng(player.PlayerRng.NonCombatGeneration.ToSerializable());
                var genPotions = new List<Dictionary<string, object?>>();
                for (int i = 0; i < open; i++)
                {
                    var gp = PotionFactory.CreateRandomPotionOutOfCombat(player, rngCopy);
                    genPotions.Add(ExportPotionPreview(gp));
                }
                if (genPotions.Count > 0)
                {
                    sections.Add(new Dictionary<string, object?>
                    {
                        ["kind"] = "potions",
                        ["label"] = $"预计获得药水 ({genPotions.Count}瓶)",
                        ["potions"] = genPotions,
                    });
                }
            }

            // 4. 始终追加固定附带的诅咒/专属牌/药水/附魔详情（去重）
            if (tipSections.Count > 0)
            {
                sections.AddRange(tipSections);
            }

            return new Dictionary<string, object?>
            {
                ["type"] = "peek_event",
                ["option_index"] = optionIndex,
                ["supported"] = sections.Count > 0,
                ["sections"] = sections,
            };
        }
        catch (Exception ex) { return ErrorWithTrace("PeekEventOption failed", ex); }
    }

    /// <summary>
    /// 从指定存档点确定性重放动作序列，仅返回最终状态（供逐张撤回/重打本场使用）。
    /// </summary>
    public Dictionary<string, object?> ReplayActions(
        string saveJson,
        List<(string action, Dictionary<string, object?>? args)> actions,
        string lang = "en")
    {
        try
        {
            var state = LoadSave(saveJson, lang);
            if (state.TryGetValue("type", out var t) && string.Equals(t as string, "error", StringComparison.Ordinal))
                return state;

            foreach (var (act, actArgs) in actions)
            {
                state = ExecuteAction(act, actArgs);
                if (state.TryGetValue("type", out var at) && string.Equals(at as string, "error", StringComparison.Ordinal))
                    return state;
            }
            return state;
        }
        catch (Exception ex) { return ErrorWithTrace("ReplayActions failed", ex); }
    }

    // ─── Game actions ───
    public Dictionary<string, object?> LoadSave(string saveJson, string lang = "en")
    {
        try
        {
            if (_runState != null)
                CleanUp();
            LocPatches.ClearRecentDeckUpgrades();
            _loc.Lang = lang;
            EnsureModelDbInitialized();
            SyncLocManagerLanguage(lang);

            Log("Loading save file...");

            if (!ValidateSaveSchemaVersion(saveJson, out var schemaError))
                return Error($"Save schema mismatch: {schemaError}");

            var readResult = SaveManager.FromJson<SerializableRun>(saveJson);
            if (!readResult.Success || readResult.SaveData == null)
                return Error($"Failed to parse save file: {readResult.Status} {readResult.ErrorMessage}");

            var save = readResult.SaveData;
            Log($"Save loaded: seed={save.SerializableRng?.Seed}, act={save.CurrentActIndex}, ascension={save.Ascension}");

            _runState = RunState.FromSerializable(save);
            if (_runState == null)
                return Error("Failed to create RunState from save");
            _combatTurnTimedOut = false;

            Log($"RunState created, players={_runState.Players?.Count}");

            var netService = new NetSingleplayerGameService();
            RunManager.Instance.SetUpSavedSingleplayer(_runState, save).GetAwaiter().GetResult();
            LocalContext.NetId = netService.NetId;

            CombatManager.Instance.TurnStarted += _ => _turnStarted.Set();
            CombatManager.Instance.CombatEnded += _ => _combatEnded.Set();
            InstallCardSelector();
            LocPatches._bundleSimRef = this;

            var savedRoom = _runState.CurrentRoom;

            // Save visited coords before Launch (EnterAct will clear them)
            var savedVisitedCoords = _runState.VisitedMapCoords?.ToList() ?? new List<MapCoord>();
            var shouldResumeInitialNeow = IsInitialNeowSave(saveJson);
            Log($"Save has {savedVisitedCoords.Count} visited coords");

            RunManager.Instance.Launch();
            Log("Run launched");

            if (savedRoom is MapRoom || savedRoom == null)
            {
                // Preserve Neow for saves created before the first blessing choice.
                // Once the run has visited at least one map node, re-entering Act 1
                // should not send the player back through the Ancient start node.
                if (_runState.CurrentActIndex == 0 && savedVisitedCoords.Count > 0)
                    _runState.ExtraFields.StartedWithNeow = false;
                RunManager.Instance.EnterAct(_runState.CurrentActIndex, doTransition: false).GetAwaiter().GetResult();
                _syncCtx.Pump();
                Log($"Entered Act {_runState.CurrentActIndex}");

                if (shouldResumeInitialNeow && _runState.Map?.StartingMapPoint != null)
                {
                    Log("Restoring initial Neow event");
                    RunManager.Instance.EnterMapCoord(_runState.Map.StartingMapPoint.coord).GetAwaiter().GetResult();
                    _syncCtx.Pump();
                }

                // EnterAct clears visited coords and ActFloor — restore them from save
                if (savedVisitedCoords.Count > 0)
                {
                    if (_runState.VisitedMapCoords == null || _runState.VisitedMapCoords.Count == 0)
                    {
                        foreach (var coord in savedVisitedCoords)
                            _runState.AddVisitedMapCoord(coord);
                    }
                    _runState.ActFloor = savedVisitedCoords.Count;
                    var last = savedVisitedCoords[^1];
                    Log($"Restored map position: floor={_runState.ActFloor}, coord=({last.col},{last.row})");
                }
            }
            else
            {
                Log($"Preserving saved room: {savedRoom.GetType().Name}");
            }

            return DetectDecisionPoint();
        }
        catch (Exception ex)
        {
            return ErrorWithTrace("LoadSave failed", ex);
        }
    }

    /// <summary>
    /// Expected run save <c>schema_version</c> (lazy: first load_save only, so StartRun never fails on reflection).
    /// Order: <c>STS2_SAVE_SCHEMA_VERSION</c> env → reflect sts2.dll → unknown, defer to SaveManager.
    /// </summary>
    private static int? GetExpectedSaveSchemaVersion()
    {
        if (_expectedSaveSchemaVersionReady)
            return _expectedSaveSchemaVersion;
        lock (_expectedSaveSchemaVersionLock)
        {
            if (_expectedSaveSchemaVersionReady)
                return _expectedSaveSchemaVersion;
            _expectedSaveSchemaVersion = ResolveExpectedSaveSchemaVersion();
            _expectedSaveSchemaVersionReady = true;
            return _expectedSaveSchemaVersion;
        }
    }

    private static int? ResolveExpectedSaveSchemaVersion()
    {
        var env = Environment.GetEnvironmentVariable("STS2_SAVE_SCHEMA_VERSION");
        if (!string.IsNullOrWhiteSpace(env) && int.TryParse(env.Trim(), out var envVer))
            return envVer;

        var reflected = TryReflectLatestSaveSchemaVersion();
        if (reflected.HasValue)
            return reflected.Value;

        Console.Error.WriteLine(
            "[Sts2Headless] Could not read save schema from sts2.dll; deferring schema compatibility " +
            "to SaveManager.FromJson. Set STS2_SAVE_SCHEMA_VERSION to enforce a specific version.");
        return null;
    }

    /// <summary>Find static parameterless GetLatestSchemaVersion (or close) on sts2; supports int/uint/long.</summary>
    private static int? TryReflectLatestSaveSchemaVersion()
    {
        var asm = typeof(SerializableRun).Assembly;
        Type[] types;
        try
        {
            types = asm.GetTypes();
        }
        catch (ReflectionTypeLoadException ex)
        {
            types = ex.Types.Where(t => t != null).Cast<Type>().ToArray();
        }

        var candidates = new List<(int score, string typeName, int value)>();
        foreach (var t in types)
        {
            MethodInfo? m;
            try
            {
                foreach (var name in new[] { "GetLatestSchemaVersion", "GetLatestVersion" })
                {
                    m = t.GetMethod(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static,
                        null, Type.EmptyTypes, null);
                    if (m == null) continue;
                    var tn = t.FullName ?? "";
                    // Avoid unrelated static GetLatestVersion() elsewhere in the assembly.
                    if (name == "GetLatestVersion" && !tn.Contains("Saves", StringComparison.Ordinal))
                        continue;

                    var conv = TryConvertSchemaNumber(m.Invoke(null, null));
                    if (!conv.HasValue) continue;

                    var score = name == "GetLatestSchemaVersion" ? 100 : 0;
                    if (tn.Contains("Saves", StringComparison.Ordinal)) score += 50;
                    if (tn.Contains("Schema", StringComparison.Ordinal) || tn.Contains("Migration", StringComparison.Ordinal))
                        score += 25;
                    candidates.Add((score, tn, conv.Value));
                }
            }
            catch
            {
                // type may not support full reflection on this runtime
            }
        }

        if (candidates.Count == 0)
            return null;

        var best = candidates.OrderByDescending(c => c.score).ThenBy(c => c.typeName).First();
        return best.value;
    }

    private static int? TryConvertSchemaNumber(object? value) => value switch
    {
        int i => i,
        uint u => u <= int.MaxValue ? (int)u : null,
        long l => l >= int.MinValue && l <= int.MaxValue ? (int)l : null,
        short s => s,
        ushort us => us,
        byte b => b,
        _ => null,
    };

    private static bool ValidateSaveSchemaVersion(string saveJson, out string error)
    {
        error = "";
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(saveJson);
            var root = doc.RootElement;

            if (!root.TryGetProperty("schema_version", out var versionElem))
            {
                error = "missing schema_version";
                return false;
            }

            if (versionElem.ValueKind != System.Text.Json.JsonValueKind.Number ||
                !versionElem.TryGetInt32(out var schemaVersion))
            {
                error = "schema_version is not a valid integer";
                return false;
            }

            var expected = GetExpectedSaveSchemaVersion();
            if (expected.HasValue && schemaVersion != expected.Value)
            {
                error = $"expected v{expected.Value}, got v{schemaVersion}";
                return false;
            }

            return true;
        }
        catch (Exception ex)
        {
            error = $"could not inspect save: {ex.Message}";
            return false;
        }
    }

    private static bool TrySetPropertyValue(object target, string propertyName, object? value)
    {
        var prop = target.GetType().GetProperty(propertyName);
        if (prop?.CanWrite != true)
            return false;
        prop.SetValue(target, value);
        return true;
    }

    private static bool IsInitialNeowSave(string saveJson)
    {
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(saveJson);
            var root = doc.RootElement;

            if (!root.TryGetProperty("current_act_index", out var actIndexElem) || actIndexElem.GetInt32() != 0)
                return false;

            var hasVisitedCoords = root.TryGetProperty("visited_map_coords", out var visitedElem)
                                && visitedElem.ValueKind == System.Text.Json.JsonValueKind.Array
                                && visitedElem.GetArrayLength() > 0;
            if (hasVisitedCoords)
                return false;

            return root.TryGetProperty("extra_fields", out var extraFieldsElem)
                && extraFieldsElem.ValueKind == System.Text.Json.JsonValueKind.Object
                && extraFieldsElem.TryGetProperty("started_with_neow", out var startedElem)
                && startedElem.ValueKind == System.Text.Json.JsonValueKind.True;
        }
        catch
        {
            return false;
        }
    }

    private static bool TryRollbackSerializedSaveToPreRoom(SerializableRun serializableRun, out string error)
    {
        error = "";

        var saveType = serializableRun.GetType();
        var visitedProp = saveType.GetProperty("VisitedMapCoords");
        if (visitedProp == null)
        {
            error = "Save data is missing VisitedMapCoords";
            return false;
        }

        var visitedValue = visitedProp.GetValue(serializableRun);
        var visitedItems = new List<object?>();
        if (visitedValue is System.Collections.IEnumerable visitedEnumerable)
        {
            foreach (var item in visitedEnumerable)
                visitedItems.Add(item);
        }

        if (visitedItems.Count == 0)
        {
            error = "Cannot roll back save before the first room";
            return false;
        }

        visitedItems.RemoveAt(visitedItems.Count - 1);

        var visitedType = visitedProp.PropertyType;
        if (visitedType.IsArray)
        {
            var elementType = visitedType.GetElementType()!;
            var array = Array.CreateInstance(elementType, visitedItems.Count);
            for (int i = 0; i < visitedItems.Count; i++)
                array.SetValue(visitedItems[i], i);
            visitedProp.SetValue(serializableRun, array);
        }
        else if (visitedType.IsGenericType)
        {
            var elementType = visitedType.GetGenericArguments()[0];
            var listType = typeof(List<>).MakeGenericType(elementType);
            var list = (System.Collections.IList)Activator.CreateInstance(listType)!;
            foreach (var item in visitedItems)
                list.Add(item);
            visitedProp.SetValue(serializableRun, list);
        }
        else
        {
            error = $"Unsupported VisitedMapCoords type: {visitedType.Name}";
            return false;
        }

        TrySetPropertyValue(serializableRun, "ActFloor", visitedItems.Count);
        TrySetPropertyValue(serializableRun, "CurrentMapCoord", visitedItems.Count > 0 ? visitedItems[^1] : null);
        TrySetPropertyValue(serializableRun, "PreFinishedRoom", null);
        TrySetPropertyValue(serializableRun, "CurrentRoom", null);
        return true;
    }

    public Dictionary<string, object?> SaveCheckpoint(string? outputPath)
    {
        try
        {
            if (_runState == null)
                return Error("No active run to save");

            if (string.IsNullOrEmpty(outputPath))
                return Error("No output path specified for quit save");

            var currentRoom = _runState.CurrentRoom;
            SerializableRun serializableRun;

            if (currentRoom is MapRoom || currentRoom == null)
            {
                Log($"Saving map checkpoint (room={currentRoom?.GetType().Name ?? "null"}, outputPath={outputPath})...");
                serializableRun = RunManager.Instance.ToSave(currentRoom);
            }
            else
            {
                Log($"Saving pre-room checkpoint from {currentRoom.GetType().Name} (outputPath={outputPath})...");
                serializableRun = RunManager.Instance.ToSave(new MapRoom());
                if (!TryRollbackSerializedSaveToPreRoom(serializableRun, out var rollbackError))
                    return Error($"Cannot save checkpoint: {rollbackError}");
            }

            var saveJson = SaveManager.ToJson(serializableRun);
            Log($"Serialized save: {saveJson.Length} chars");

            var dir = System.IO.Path.GetDirectoryName(outputPath);
            if (!string.IsNullOrEmpty(dir))
                System.IO.Directory.CreateDirectory(dir);
            System.IO.File.WriteAllText(outputPath, saveJson);
            Log($"Save written to: {outputPath}");

            return new Dictionary<string, object?>
            {
                ["type"] = "save_result",
                ["success"] = true,
                ["path"] = outputPath,
                ["size"] = saveJson.Length,
                ["room_type"] = currentRoom?.GetType().Name,
            };
        }
        catch (Exception ex)
        {
            return ErrorWithTrace("SaveCheckpoint failed", ex);
        }
    }
    public Dictionary<string, object?> ExecuteAction(string action, Dictionary<string, object?>? args)
    {
        try
        {
            if (_runState == null)
                return Error("No run in progress");

            var player = _runState.Players[0];

            if (_combatTurnTimedOut)
            {
                _syncCtx.Pump();
                if (CombatManager.Instance.IsInProgress && !IsPlayPhase() &&
                    !player.Creature.IsDead && !HasPendingSelection)
                    return CombatTurnTimeoutState(player);

                // Surface recovery before accepting another action. In particular, a
                // retried end_turn must not end the newly resumed turn a second time.
                _combatTurnTimedOut = false;
                return DetectDecisionPoint();
            }

            Dictionary<string, object?> actionResult = action switch
            {
                "select_map_node" => DoMapSelect(player, args),
                "play_card" => DoPlayCard(player, args),
                "end_turn" => DoEndTurn(player),
                "choose_option" => DoChooseOption(player, args),
                "select_card_reward" => DoSelectCardReward(player, args),
                "skip_card_reward" => DoSkipCardReward(player),
                "select_card_reward_alternative" => DoSelectCardRewardAlternative(player, args),
                "claim_pending_potion" => DoClaimPendingPotion(player, args),
                "skip_pending_potions" => DoSkipPendingPotions(player),
                "buy_card" => DoBuyCard(player, args),
                "buy_relic" => DoBuyRelic(player, args),
                "buy_potion" => DoBuyPotion(player, args),
                "buy_blitz_entry" => DoBuyBlitzEntry(player, args),
                "remove_card" => DoRemoveCard(player),
                "throw_foul_potion" => DoThrowFoulPotion(player, args),
                "crystal_sphere_click" => DoCrystalSphereClick(player, args),
                "crystal_sphere_tool" => DoCrystalSphereTool(player, args),
                "select_bundle" => DoSelectBundle(player, args),
                "select_cards" => DoSelectCards(player, args),
                "skip_select" => DoSkipSelect(player),
                "use_potion" => DoUsePotion(player, args),
                "discard_potion" => DoDiscardPotion(player, args),
                "leave_room" => DoLeaveRoom(player),
                "proceed" => DoProceed(player),
                _ => Error($"Unknown action: {action}"),
            };
            return AttachPendingUpgradeNotice(actionResult);
        }
        catch (Exception ex)
        {
            return ErrorWithTrace($"Action '{action}' failed", ex);
        }
    }

    #region Actions

    private Dictionary<string, object?> DoMapSelect(Player player, Dictionary<string, object?>? args)
    {
        if (args == null || !args.ContainsKey("col") || !args.ContainsKey("row"))
            return Error("select_map_node requires 'col' and 'row'");

        // Reset tracking for new room
        _rewardsProcessed = false;
        _pendingCardReward = null;
        _pendingCardRewardQueue.Clear();
        _pendingInteractiveRewards.Clear();
        _pendingBackgroundRewardTask = null;
        _fakeMerchantLeft = false;
        _pendingCardAlternatives.Clear();
        _pendingPotionRewards.Clear();
        lock (_pendingCustomPotionRewards) { _pendingCustomPotionRewards.Clear(); }
        ActiveCrystalSphere = null;
        _pendingRewards = null;
        _lastKnownHp = player.Creature?.CurrentHp ?? 0;

        var col = Convert.ToInt32(args["col"]);
        var row = Convert.ToInt32(args["row"]);
        var coord = new MapCoord((byte)col, (byte)row);

        Log($"Moving to map coord ({col},{row})");

        // BUG-013: Wait for any pending actions (relic sessions, etc.) to complete before entering new room
        WaitForActionExecutor();
        _syncCtx.Pump();

        // Call EnterMapCoord directly (same as what MoveToMapCoordAction does in TestMode)
        // This avoids the action executor which can swallow errors silently.
        RunManager.Instance.EnterMapCoord(coord).GetAwaiter().GetResult();
        _syncCtx.Pump();
        WaitForActionExecutor();

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoPlayCard(Player player, Dictionary<string, object?>? args)
    {
        if (args == null || !args.ContainsKey("card_index"))
            return Error("play_card requires 'card_index'");

        var cardIndex = Convert.ToInt32(args["card_index"]);
        var pcs = player.PlayerCombatState;
        if (pcs == null)
            return Error("Not in combat");

        var hand = pcs.Hand.Cards;
        if (cardIndex < 0 || cardIndex >= hand.Count)
            return Error($"Invalid card index {cardIndex}, hand has {hand.Count} cards");

        var card = hand[cardIndex];

        // Determine target based on card's TargetType first
        // Self/None/All cards: target = null (game handles internally)
        // AnyEnemy cards: use target_index or auto-pick first alive enemy
        Creature? target = null;
        var cardTargetType = card.TargetType;
        if (cardTargetType == TargetType.AnyEnemy)
        {
            // Use caller's target_index if provided
            if (args.TryGetValue("target_index", out var targetObj) && targetObj != null)
            {
                var targetIndex = Convert.ToInt32(targetObj);
                var state = CombatManager.Instance.DebugOnlyGetState();
                if (state != null)
                {
                    var enemies = state.Enemies.Where(e => e != null && e.IsAlive).ToList();
                    if (targetIndex >= 0 && targetIndex < enemies.Count)
                        target = enemies[targetIndex];
                }
            }
            // No target_index given: only auto-target when the choice is unambiguous
            // (a single alive enemy). With multiple enemies, picking one is a real game
            // decision — return an error instead of silently targeting enemy 0 (#79).
            if (target == null)
            {
                var state = CombatManager.Instance.DebugOnlyGetState();
                var alive = state?.Enemies?.Where(e => e != null && e.IsAlive).ToList() ?? new();
                if (alive.Count == 1)
                    target = alive[0];
                else if (alive.Count > 1)
                    return Error($"Card {card.Id.Entry} targets a single enemy (AnyEnemy); " +
                                 $"'target_index' is required when multiple enemies are alive ({alive.Count}).");
            }
        }
        // All other target types (None, All, etc.) → leave target as null

        // Check if card can be played
        if (!card.CanPlay(out var reason, out var _))
        {
            return Error($"Cannot play card {card.GetType().Name}: {reason}");
        }

        Log($"Playing card {card.GetType().Name} (index {cardIndex}) targeting {(target != null ? target.Monster?.GetType().Name ?? "creature" : "none")}");

        var handCountBefore = hand.Count;

        var playAction = new PlayCardAction(card, target);
        RunManager.Instance.ActionQueueSet.EnqueueWithoutSynchronizing(playAction);
        WaitForActionExecutor();

        // Check if card play had no effect (hand unchanged, same card still at same index)
        var handAfter = pcs.Hand.Cards;
        if (handAfter.Count == handCountBefore && cardIndex < handAfter.Count && handAfter[cardIndex] == card)
        {
            return Error($"Card could not be played (still in hand after action): {card.GetType().Name} [{card.Id}]");
        }

        return DetectDecisionPoint();
    }

    // STS2 build 23372702 removed CombatManager.IsPlayPhase (global) in favor of a
    // per-player PlayerCombatState.Phase. Headless is single-player, so the local
    // player (Players[0]) being in the Play phase is the equivalent signal.
    private bool IsPlayPhase()
    {
        var p = (_runState != null && _runState.Players.Count > 0) ? _runState.Players[0] : null;
        return p?.PlayerCombatState?.Phase == MegaCrit.Sts2.Core.Combat.PlayerTurnPhase.Play;
    }

    private Dictionary<string, object?> DoEndTurn(Player player)
    {
        // A pending card / card-reward / bundle selection is an unresolved prompt; ending
        // the turn here would silently mutate combat instead. Surface the prompt unchanged
        // and let the caller resolve it first (#61).
        if (_cardSelector.HasPending || _cardSelector.HasPendingReward || _pendingBundles != null)
        {
            Log("end_turn ignored: a card selection is pending");
            return DetectDecisionPoint();
        }

        if (!IsPlayPhase())
        {
            // Might be between phases — pump and check
            _syncCtx.Pump();
            if (!IsPlayPhase())
            {
                if (!CombatManager.Instance.IsInProgress || player.Creature.IsDead)
                    return DetectDecisionPoint();
                // Brief wait for ThreadPool if sync context didn't catch it
                Thread.Sleep(100);
                _syncCtx.Pump();
                if (!IsPlayPhase())
                {
                    if (!CombatManager.Instance.IsInProgress || player.Creature.IsDead || HasPendingSelection)
                        return DetectDecisionPoint();
                    _combatTurnTimedOut = true;
                    return CombatTurnTimeoutState(player);
                }
            }
        }

        // Ensure no actions are still running before ending turn
        WaitForActionExecutor();

        Log($"Ending turn (round={CombatManager.Instance.DebugOnlyGetState()?.RoundNumber ?? 0})");
        _turnStarted.Reset();
        _combatEnded.Reset();

        // Submit exactly once. Cancelling and resubmitting can leave queued EndTurn
        // actions that skip an extra turn when the original continuation eventually resumes.
        // Keep yield suppression on through multi-hit attacks and the bounded wait.
        YieldPatches.SuppressYield = true;
        try
        {
            PlayerCmd.EndTurn(player, canBackOut: false);
            var deadline = Environment.TickCount64 + 5000;
            while (true)
            {
                _syncCtx.Pump();
                if (!CombatManager.Instance.IsInProgress || player.Creature.IsDead || HasPendingSelection)
                    break;
                if (_turnStarted.IsSet && IsPlayPhase()) break;
                if (Environment.TickCount64 >= deadline) break;
                Thread.Sleep(5);
            }
        }
        finally
        {
            YieldPatches.SuppressYield = false;
        }

        // A stalled phase transition is an engine error, not evidence of player death.
        // Completion/death and external selections still use their normal decision paths.
        if (CombatManager.Instance.IsInProgress && !IsPlayPhase() &&
            !player.Creature.IsDead && !HasPendingSelection)
        {
            _combatTurnTimedOut = true;
            return CombatTurnTimeoutState(player);
        }

        return DetectDecisionPoint();
    }

    private void AdvancePendingCardReward()
    {
        _pendingCardAlternatives.Clear();
        _pendingCardReward = _pendingCardRewardQueue.Count > 0 ? _pendingCardRewardQueue.Dequeue() : null;
    }

    private List<Dictionary<string, object?>> ExportCardRewardAlternatives(IReadOnlyList<CardRewardAlternative>? alts)
    {
        var list = new List<Dictionary<string, object?>>();
        if (alts == null) return list;
        for (int i = 0; i < alts.Count; i++)
        {
            var a = alts[i];
            var key = "OPTION_" + a.OptionId.ToUpperInvariant() + ".name";
            var title = _loc.Bilingual("card_reward_ui", key);
            if (string.IsNullOrEmpty(title) || title == key) title = a.OptionId;
            list.Add(new Dictionary<string, object?>
            {
                ["index"] = i,
                ["option_id"] = a.OptionId,
                ["title"] = title,
                ["completes_reward"] = a.AfterSelected != MegaCrit.Sts2.Core.Entities.Rewards.PostAlternateCardRewardAction.DoNothing,
            });
        }
        return list;
    }

    private void DrainCustomPotionRewards()
    {
        lock (_pendingCustomPotionRewards)
        {
            if (_pendingCustomPotionRewards.Count > 0)
            {
                _pendingPotionRewards.AddRange(_pendingCustomPotionRewards);
                _pendingCustomPotionRewards.Clear();
            }
        }
    }

    private bool HasAnyPendingPrompt =>
        _cardSelector.HasPending || _cardSelector.HasPendingReward || _pendingBundles != null ||
        (ActiveCrystalSphere != null && !ActiveCrystalSphere.IsFinished);

    private bool RunBackgroundWithSelectionYield(Func<Task> work, string label)
    {
        var task = Task.Run(work);
        for (int i = 0; i < 120; i++)
        {
            _syncCtx.Pump();
            if (HasAnyPendingPrompt)
            {
                _pendingBackgroundRewardTask = task;
                Log($"{label}: yielded for pending player selection");
                return true;
            }
            if (task.IsCompleted) break;
            Thread.Sleep(10);
        }
        if (!task.IsCompleted) task.Wait(2500);
        _syncCtx.Pump();
        WaitForActionExecutor();
        if (task.IsFaulted && task.Exception != null)
            Log($"{label} faulted: {task.Exception.GetBaseException().Message}");
        if (HasAnyPendingPrompt && !task.IsCompleted)
            _pendingBackgroundRewardTask = task;
        return HasAnyPendingPrompt;
    }

    private void WaitForBackgroundRewardTask()
    {
        var task = _pendingBackgroundRewardTask;
        if (task == null) return;
        var deadline = Environment.TickCount64 + 3000;
        while (!task.IsCompleted)
        {
            _syncCtx.Pump();
            if (task.IsCompleted) break;
            if (HasAnyPendingPrompt) return;
            if (Environment.TickCount64 >= deadline) break;
            Thread.Sleep(5);
        }
        if (task.IsCompleted)
        {
            _pendingBackgroundRewardTask = null;
            _syncCtx.Pump();
            WaitForActionExecutor();
        }
    }

    private Dictionary<string, object?> DoSelectCardReward(Player player, Dictionary<string, object?>? args)
    {
        if (_cardSelector.HasPendingReward)
        {
            if (args == null || !args.ContainsKey("card_index"))
                return Error("select_card_reward requires 'card_index'");
            var idx = Convert.ToInt32(args["card_index"]);
            Log($"Resolving event card reward: index {idx}");
            _cardSelector.ResolveReward(idx);
            Thread.Sleep(50);
            _syncCtx.Pump();
            WaitForActionExecutor();
            return DetectDecisionPoint();
        }

        if (_pendingCardReward == null)
            return Error("No pending card reward");
        if (args == null || !args.ContainsKey("card_index"))
            return Error("select_card_reward requires 'card_index'");

        var cardIndex = Convert.ToInt32(args["card_index"]);
        var cards = _pendingCardReward.Cards.ToList();
        if (cardIndex < 0 || cardIndex >= cards.Count)
            return Error($"Invalid card index {cardIndex}, {cards.Count} cards available");

        var card = cards[cardIndex];
        Log($"Selected card reward: {card.GetType().Name}");

        try
        {
            MegaCrit.Sts2.Core.Commands.CardPileCmd
                .Add(card, MegaCrit.Sts2.Core.Entities.Cards.PileType.Deck)
                .GetAwaiter().GetResult();
            _syncCtx.Pump();
            RunManager.Instance.RewardSynchronizer.SyncLocalObtainedCard(card);
        }
        catch (Exception ex) { Log($"Add card to deck: {ex.Message}"); }

        AdvancePendingCardReward();
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSkipCardReward(Player player)
    {
        if (_cardSelector.HasPendingReward)
        {
            Log("Skipping event card reward");
            _cardSelector.SkipReward();
            Thread.Sleep(50);
            _syncCtx.Pump();
            WaitForActionExecutor();
            return DetectDecisionPoint();
        }
        if (_pendingCardReward != null)
        {
            Log("Skipping card reward");
            try { _pendingCardReward.OnSkipped(); } catch { }
            AdvancePendingCardReward();
            return DetectDecisionPoint();
        }
        if (_pendingPotionRewards.Count > 0)
        {
            _pendingPotionRewards.Clear();
            return DetectDecisionPoint();
        }
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSelectCardRewardAlternative(Player player, Dictionary<string, object?>? args)
    {
        int altIdx = -1;
        string? optId = null;
        if (args != null)
        {
            if (args.TryGetValue("index", out var iv) && iv != null) altIdx = Convert.ToInt32(iv);
            else if (args.TryGetValue("alt_index", out var aiv) && aiv != null) altIdx = Convert.ToInt32(aiv);
            if (args.TryGetValue("option_id", out var ov) && ov != null) optId = ov.ToString();
        }

        if (_cardSelector.HasPendingReward)
        {
            var evAlts = _cardSelector.PendingRewardAlternatives;
            if (evAlts == null || evAlts.Count == 0)
                return Error("No card reward alternatives available");
            if (altIdx < 0 && !string.IsNullOrEmpty(optId))
                altIdx = evAlts.FindIndex(a => string.Equals(a.OptionId, optId, StringComparison.OrdinalIgnoreCase));
            if (altIdx < 0 || altIdx >= evAlts.Count)
                return Error($"Invalid alternative index {altIdx}");
            Log($"Resolving event card reward alternative: {evAlts[altIdx].OptionId}");
            _cardSelector.ResolveRewardAlternative(altIdx);
            Thread.Sleep(60);
            _syncCtx.Pump();
            WaitForActionExecutor();
            return DetectDecisionPoint();
        }

        if (_pendingCardReward == null || _pendingCardAlternatives.Count == 0)
            return Error("No card reward alternatives available");

        if (altIdx < 0 && !string.IsNullOrEmpty(optId))
            altIdx = _pendingCardAlternatives.FindIndex(a => string.Equals(a.OptionId, optId, StringComparison.OrdinalIgnoreCase));
        if (altIdx < 0 || altIdx >= _pendingCardAlternatives.Count)
            return Error($"Invalid alternative index {altIdx}");

        var alt = _pendingCardAlternatives[altIdx];
        Log($"Selecting card reward alternative: {alt.OptionId} (after={alt.AfterSelected})");
        RunBackgroundWithSelectionYield(() => alt.OnSelect(), $"CardRewardAlt:{alt.OptionId}");

        if (alt.AfterSelected != MegaCrit.Sts2.Core.Entities.Rewards.PostAlternateCardRewardAction.DoNothing)
        {
            AdvancePendingCardReward();
        }
        else
        {
            _pendingCardAlternatives = CardRewardAlternative.Generate(_pendingCardReward)
                .Where(a => !string.Equals(a.OptionId, "Skip", StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoClaimPendingPotion(Player player, Dictionary<string, object?>? args)
    {
        if (_pendingPotionRewards.Count == 0)
            return Error("当前没有待领取的药水");
        if (!player.HasOpenPotionSlots)
            return Error("药水栏已满，请先点击 × 丢弃或饮用一瓶旧药水后再领取");

        int idx = 0;
        if (args != null && args.TryGetValue("potion_index", out var pv) && pv != null)
            idx = Convert.ToInt32(pv);
        else if (args != null && args.TryGetValue("index", out var iv) && iv != null)
            idx = Convert.ToInt32(iv);
        if (idx < 0 || idx >= _pendingPotionRewards.Count)
            return Error($"Invalid pending potion index {idx}");

        var pr = _pendingPotionRewards[idx];
        try
        {
            pr.SelectUnsynchronized().GetAwaiter().GetResult();
            _syncCtx.Pump();
            _pendingPotionRewards.RemoveAt(idx);
        }
        catch (Exception ex)
        {
            return Error($"领取药水失败: {ex.Message}");
        }
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSkipPendingPotions(Player player)
    {
        _pendingPotionRewards.Clear();
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoBuyCard(Player player, Dictionary<string, object?>? args)
    {
        if (_runState?.CurrentRoom is not MerchantRoom merchantRoom)
            return Error("Not in a shop");
        if (args == null || !args.ContainsKey("card_index"))
            return Error("buy_card requires 'card_index'");

        var idx = Convert.ToInt32(args["card_index"]);
        var allEntries = RunManager.Instance.MerchantSynchronizer.GetLocalInventory().CharacterCardEntries
            .Concat(RunManager.Instance.MerchantSynchronizer.GetLocalInventory().ColorlessCardEntries).ToList();
        if (idx < 0 || idx >= allEntries.Count)
            return Error($"Invalid card index {idx}");

        var entry = allEntries[idx];
        if (!entry.IsStocked) return Error("Card already purchased");
        if (player.Gold < entry.Cost) return Error("Not enough gold");

        var cardName = entry.CreationResult?.Card?.GetType().Name ?? "?";
        var cardCost = entry.Cost;
        try
        {
            entry.OnTryPurchaseUnsynchronized(RunManager.Instance.MerchantSynchronizer.GetLocalInventory()).GetAwaiter().GetResult();
            _syncCtx.Pump();
            Log($"Bought card: {cardName} for {cardCost}g");
        }
        catch (Exception ex) { return Error($"Buy card failed: {ex.Message}"); }

        return DetectDecisionPoint();
    }

    private bool IsInFakeMerchantEvent(out MegaCrit.Sts2.Core.Models.Events.FakeMerchant? fakeMerchant)
    {
        fakeMerchant = null;
        if (_runState?.CurrentRoom is EventRoom)
        {
            var ev = RunManager.Instance.EventSynchronizer?.GetLocalEvent();
            if (ev is MegaCrit.Sts2.Core.Models.Events.FakeMerchant fm && !fm.StartedFight && !_fakeMerchantLeft)
            {
                fakeMerchant = fm;
                return true;
            }
        }
        return false;
    }

    private Dictionary<string, object?> DoBuyRelic(Player player, Dictionary<string, object?>? args)
    {
        bool isFakeMerchant = IsInFakeMerchantEvent(out var fm);
        if (_runState?.CurrentRoom is not MerchantRoom && !isFakeMerchant)
            return Error("Not in a shop");
        if (args == null || !args.ContainsKey("relic_index"))
            return Error("buy_relic requires 'relic_index'");

        var idx = Convert.ToInt32(args["relic_index"]);
        var inv = isFakeMerchant ? fm!.Inventory : RunManager.Instance.MerchantSynchronizer.GetLocalInventory();
        var entries = inv.RelicEntries;
        if (idx < 0 || idx >= entries.Count) return Error($"Invalid relic index {idx}");

        var entry = entries[idx];
        if (!entry.IsStocked) return Error("Relic already purchased");
        if (player.Gold < entry.Cost) return Error("Not enough gold");

        var relicName = entry.Model?.GetType().Name ?? "?";
        var relicCost = entry.Cost;
        try
        {
            // The pickup effect can open a card_select, card_reward, or custom potion/relic rewards
            // (e.g. KIFUDA, DOLLY'S MIRROR, ORRERY, CAULDRON).
            RunBackgroundWithSelectionYield(() => entry.OnTryPurchaseUnsynchronized(inv), $"BuyRelic:{relicName}");
            DrainCustomPotionRewards();
            Log($"Bought relic: {relicName} for {relicCost}g");
        }
        catch (Exception ex) { return Error($"Buy relic failed: {ex.Message}"); }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoBuyBlitzEntry(Player player, Dictionary<string, object?>? args)
    {
        if (_runState?.CurrentRoom is not MerchantRoom)
            return Error("Not in a shop");
        if (args == null || (!args.ContainsKey("index") && !args.ContainsKey("blitz_index")))
            return Error("buy_blitz_entry requires 'index'");

        var idx = Convert.ToInt32(args.ContainsKey("index") ? args["index"] : args["blitz_index"]);
        var inv = RunManager.Instance.MerchantSynchronizer.GetLocalInventory();
        var entries = inv?.BlitzEntries;
        if (entries == null || idx < 0 || idx >= entries.Count)
            return Error($"Invalid blitz entry index {idx}");

        var entry = entries[idx];
        if (!entry.IsStocked) return Error("Blitz entry already used or disabled");
        if (player.Gold < entry.Cost) return Error("Not enough gold");

        try
        {
            RunBackgroundWithSelectionYield(() => entry.OnTryPurchaseUnsynchronized(inv!), $"BuyBlitz:{entry.MerchantEntryType}");
            DrainCustomPotionRewards();
            Log($"Purchased blitz entry {idx}: {entry.MerchantEntryType}");
        }
        catch (Exception ex) { return Error($"Buy blitz entry failed: {ex.Message}"); }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoThrowFoulPotion(Player player, Dictionary<string, object?>? args)
    {
        var foul = player.Potions?.OfType<MegaCrit.Sts2.Core.Models.Potions.FoulPotion>().FirstOrDefault();
        if (foul == null)
            return Error("没有可用的臭药水");
        return ExecuteFoulPotionInShopOrFakeMerchant(player, foul);
    }

    private Dictionary<string, object?> ExecuteFoulPotionInShopOrFakeMerchant(Player player, MegaCrit.Sts2.Core.Models.Potions.FoulPotion foul)
    {
        if (_runState?.CurrentRoom is MerchantRoom)
        {
            try
            {
                var goldAmount = foul.DynamicVars.Gold.BaseValue;
                MegaCrit.Sts2.Core.Commands.PotionCmd.Discard(foul).GetAwaiter().GetResult();
                MegaCrit.Sts2.Core.Commands.PlayerCmd.GainGold(goldAmount, player).GetAwaiter().GetResult();
                _syncCtx.Pump();
                Log($"Threw FoulPotion at Merchant: +{goldAmount}g");
                return DetectDecisionPoint();
            }
            catch (Exception ex) { return Error($"使用臭药水失败: {ex.Message}"); }
        }
        if (IsInFakeMerchantEvent(out var fm) && fm != null)
        {
            try
            {
                MegaCrit.Sts2.Core.Commands.PotionCmd.Discard(foul).GetAwaiter().GetResult();
                RunBackgroundWithSelectionYield(() => fm.FoulPotionThrown(foul), "FakeMerchantFoulPotion");
                _syncCtx.Pump();
                WaitForActionExecutor();
                Log("Threw FoulPotion at FakeMerchant: entering combat");
                return DetectDecisionPoint();
            }
            catch (Exception ex) { return Error($"向假商人投掷臭药水失败: {ex.Message}"); }
        }
        return Error("当前不在商店或假商人房间，无法投掷臭药水");
    }

    private Dictionary<string, object?> DoCrystalSphereTool(Player player, Dictionary<string, object?>? args)
    {
        var cs = ActiveCrystalSphere;
        if (cs == null || cs.IsFinished)
            return Error("No active Crystal Sphere minigame");
        var toolStr = args != null && args.TryGetValue("tool", out var t) ? t?.ToString()?.ToLowerInvariant() : null;
        var nextTool = toolStr == "small"
            ? MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Small
            : toolStr == "big"
                ? MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Big
                : (cs.CrystalSphereTool == MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Big
                    ? MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Small
                    : MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Big);
        cs.SetTool(nextTool);
        return CrystalSphereState(player, cs);
    }

    private Dictionary<string, object?> DoCrystalSphereClick(Player player, Dictionary<string, object?>? args)
    {
        var cs = ActiveCrystalSphere;
        if (cs == null || cs.IsFinished)
            return Error("No active Crystal Sphere minigame");
        if (args == null || !args.ContainsKey("x") || !args.ContainsKey("y"))
            return Error("crystal_sphere_click requires 'x' and 'y'");
        int x = Convert.ToInt32(args["x"]);
        int y = Convert.ToInt32(args["y"]);
        int w = cs.cells.GetLength(0);
        int h = cs.cells.GetLength(1);
        if (x < 0 || x >= w || y < 0 || y >= h)
            return Error($"Invalid Crystal Sphere coord ({x},{y}), expected 0..{w - 1}, 0..{h - 1}");

        try
        {
            cs.CellClicked(cs.cells[x, y]).GetAwaiter().GetResult();
            _syncCtx.Pump();
        }
        catch (Exception ex) { return Error($"Crystal Sphere click failed: {ex.Message}"); }

        if (cs.IsFinished)
        {
            ActiveCrystalSphere = null;
            // PlayMinigame() continuation will now run CompleteMinigame() -> DoLocalCrystalSphereRewards
            // which may open card_reward / card_select / pending potions via _pendingEventOptionTask.
            WaitForEventOption();
            DrainCustomPotionRewards();
            return DetectDecisionPoint();
        }
        return CrystalSphereState(player, cs);
    }

    private Dictionary<string, object?> DoBuyPotion(Player player, Dictionary<string, object?>? args)
    {
        if (_runState?.CurrentRoom is not MerchantRoom merchantRoom)
            return Error("Not in a shop");
        if (args == null || !args.ContainsKey("potion_index"))
            return Error("buy_potion requires 'potion_index'");

        var idx = Convert.ToInt32(args["potion_index"]);
        var entries = RunManager.Instance.MerchantSynchronizer.GetLocalInventory().PotionEntries;
        if (idx < 0 || idx >= entries.Count) return Error($"Invalid potion index {idx}");

        var entry = entries[idx];
        if (!entry.IsStocked) return Error("Potion already purchased");
        if (player.Gold < entry.Cost) return Error("Not enough gold");
        if (!player.HasOpenPotionSlots) return Error("药水栏已满，请先使用或丢弃一瓶药水");

        var potionName = entry.Model?.GetType().Name ?? "?";
        var potionCost = entry.Cost;
        try
        {
            entry.OnTryPurchaseUnsynchronized(RunManager.Instance.MerchantSynchronizer.GetLocalInventory()).GetAwaiter().GetResult();
            _syncCtx.Pump();
            Log($"Bought potion: {potionName} for {potionCost}g");
        }
        catch (Exception ex)
        {
            // Potion purchase sometimes NullRefs in headless (missing potion slot UI)
            Log($"Buy potion failed: {ex.Message}");
        }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoRemoveCard(Player player)
    {
        if (_runState?.CurrentRoom is not MerchantRoom merchantRoom)
            return Error("Not in a shop");

        var removal = RunManager.Instance.MerchantSynchronizer.GetLocalInventory().CardRemovalEntry;
        if (removal == null) return Error("No card removal available");
        if (!removal.IsStocked) return Error("Card removal already used");
        if (player.Gold < removal.Cost) return Error("Not enough gold");

        try
        {
            // Run on background thread so card selection can pause (same pattern as event options)
            var task = Task.Run(() => removal.OnTryPurchaseUnsynchronized(RunManager.Instance.MerchantSynchronizer.GetLocalInventory()));
            for (int i = 0; i < 100; i++)
            {
                _syncCtx.Pump();
                if (_cardSelector.HasPending) break;
                if (task.IsCompleted) break;
                Thread.Sleep(10);
            }
            if (_cardSelector.HasPending)
            {
                WaitForActionExecutor();
                return DetectDecisionPoint();
            }
            if (!task.IsCompleted) task.Wait(2000);
            _syncCtx.Pump();
            Log($"Removed card for {removal.Cost}g");
        }
        catch (Exception ex) { return Error($"Remove card failed: {ex.Message}"); }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSelectBundle(Player player, Dictionary<string, object?>? args)
    {
        if (_pendingBundleTcs == null || _pendingBundles == null)
            return Error("No pending bundle selection");
        if (args == null || !args.ContainsKey("bundle_index"))
            return Error("select_bundle requires 'bundle_index'");

        var idx = Convert.ToInt32(args["bundle_index"]);
        Log($"Bundle selection: pack {idx}");
        var bundles = _pendingBundles;
        var tcs = _pendingBundleTcs;
        _pendingBundles = null;
        _pendingBundleTcs = null;

        // Set result directly (no ContinueWith/ThreadPool)
        var selected = (idx >= 0 && idx < bundles.Count) ? bundles[idx] : bundles[0];
        tcs.TrySetResult(selected);

        _syncCtx.Pump();
        WaitForActionExecutor();
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSelectCards(Player player, Dictionary<string, object?>? args)
    {
        if (!_cardSelector.HasPending)
            return Error("No pending card selection");
        if (args == null || !args.ContainsKey("indices"))
            return Error("select_cards requires 'indices' (comma-separated card indices)");

        var indicesStr = args["indices"]?.ToString() ?? "";
        var indices = indicesStr.Split(',')
            .Select(s => int.TryParse(s.Trim(), out var v) ? v : -1)
            .Where(i => i >= 0)
            .ToArray();

        Log($"Card selection: indices [{string.Join(",", indices)}]");
        _cardSelector.ResolvePendingByIndices(indices);
        _syncCtx.Pump();
        WaitForBackgroundRewardTask();
        WaitForActionExecutor();

        // Extra wait for rest-site SMITH/COOK: the background ChooseLocalOption task
        // needs time to complete the upgrade/removal after card selection resolves.
        if (_runState?.CurrentRoom is RestSiteRoom restRoomAfterSel)
        {
            Thread.Sleep(200);
            _syncCtx.Pump();
            WaitForActionExecutor();
            DrainCustomPotionRewards();
            if (!HasAnyPendingPrompt && _pendingCardReward == null && _pendingPotionRewards.Count == 0)
            {
                // MiniatureTent keeps remaining rest-site options enabled so the player can pick another!
                if (restRoomAfterSel.Options != null && restRoomAfterSel.Options.Any(o => o.IsEnabled))
                    return RestSiteState(restRoomAfterSel);
                Log("Card selection in rest site complete, forcing to map");
                ForceToMap();
                return MapSelectState();
            }
        }

        // Extra wait for shop card removal: the purchase task needs to finish
        if (_runState?.CurrentRoom is MerchantRoom)
        {
            Thread.Sleep(200);
            _syncCtx.Pump();
            WaitForActionExecutor();
            Log("Card selection in shop (card removal), refreshing shop state");
        }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoSkipSelect(Player player)
    {
        if (_cardSelector.HasPending)
        {
            Log("Skipping card selection");
            _cardSelector.CancelPending();
            _syncCtx.Pump();
            WaitForBackgroundRewardTask();
            WaitForActionExecutor();
        }
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoUsePotion(Player player, Dictionary<string, object?>? args)
    {
        if (args == null || !args.ContainsKey("potion_index"))
            return Error("use_potion requires 'potion_index'");

        var idx = Convert.ToInt32(args["potion_index"]);
        var potionsList = player.Potions?.ToList() ?? new();
        if (idx < 0 || idx >= potionsList.Count) return Error($"Invalid potion index {idx}");
        var potion = potionsList[idx];
        if (potion == null) return Error($"No potion at index {idx}");

        // FoulPotion outside combat targets Merchant or FakeMerchant via Godot button check,
        // which is null in headless — route directly to the authentic shop/FakeMerchant effect.
        if (!CombatManager.Instance.IsInProgress && potion is MegaCrit.Sts2.Core.Models.Potions.FoulPotion foulPotion)
        {
            if (_runState?.CurrentRoom is MerchantRoom || IsInFakeMerchantEvent(out _))
                return ExecuteFoulPotionInShopOrFakeMerchant(player, foulPotion);
        }

        // Enforce PotionUsage & event potion-lock rules cleanly
        if (!player.CanUseOrRemovePotions)
            return Error("当前事件期间无法使用药水");
        if (potion.Usage == MegaCrit.Sts2.Core.Entities.Potions.PotionUsage.Automatic)
            return Error($"「{_loc.Potion(potion.Id.Entry)}」为自动触发药水，不可手动饮用");
        if (!CombatManager.Instance.IsInProgress && potion.Usage != MegaCrit.Sts2.Core.Entities.Potions.PotionUsage.AnyTime)
            return Error($"「{_loc.Potion(potion.Id.Entry)}」仅限战斗中使用");

        // Determine target based on potion's TargetType first, then fall back to target_index
        Creature? target = null;
        var potionTargetType = potion.TargetType;

        // Self-targeting potions (Flex, Fortifier, etc.) ALWAYS target the player
        // regardless of any target_index the caller provides
        if (potionTargetType == TargetType.Self || potionTargetType == TargetType.TargetedNoCreature)
        {
            target = player.Creature;
        }
        else if (potionTargetType == TargetType.AnyEnemy)
        {
            // Use caller's target_index if provided, otherwise pick first alive enemy
            if (args.TryGetValue("target_index", out var tObj) && tObj != null)
            {
                var targetIdx = Convert.ToInt32(tObj);
                var combatState = CombatManager.Instance.DebugOnlyGetState();
                if (combatState != null)
                {
                    var enemies = combatState.Enemies.Where(e => e != null && e.IsAlive).ToList();
                    if (targetIdx >= 0 && targetIdx < enemies.Count)
                        target = enemies[targetIdx];
                }
            }
            // Same single-enemy rule as play_card: only auto-target when unambiguous (#79).
            if (target == null && CombatManager.Instance.IsInProgress)
            {
                var combatState = CombatManager.Instance.DebugOnlyGetState();
                var alive = combatState?.Enemies?.Where(e => e != null && e.IsAlive).ToList() ?? new();
                if (alive.Count == 1)
                    target = alive[0];
                else if (alive.Count > 1)
                    return Error($"Potion {potion.Id.Entry} targets a single enemy (AnyEnemy); " +
                                 $"'target_index' is required when multiple enemies are alive ({alive.Count}).");
            }
        }
        // All other target types (None, All, etc.) → leave target as null

        Log($"Using potion: {potion.GetType().Name} at slot {idx} target={target?.GetType().Name ?? "none"}");
        try
        {
            var action = new MegaCrit.Sts2.Core.GameActions.UsePotionAction(potion, target, CombatManager.Instance.IsInProgress);
            RunManager.Instance.ActionQueueSet.EnqueueWithoutSynchronizing(action);
            WaitForActionExecutor();
            _syncCtx.Pump();

            // Effect may require card_select before the potion slot clears — do not discard as "stuck".
            if (_cardSelector.HasPending || _cardSelector.HasPendingReward)
                return DetectDecisionPoint();

            // Never destroy the potion silently if the engine refused to consume it
            var afterPotions = player.Potions?.ToList() ?? new();
            if (afterPotions.Contains(potion))
            {
                Log($"Potion {potion.Id.Entry} was not consumed by engine action; preserving potion");
                return Error($"当前时机无法使用「{_loc.Potion(potion.Id.Entry)}」");
            }
        }
        catch (Exception ex)
        {
            Log($"Use potion failed: {ex.Message}");
            return Error($"使用药水失败: {ex.Message}");
        }

        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoDiscardPotion(Player player, Dictionary<string, object?>? args)
    {
        if (args == null || !args.ContainsKey("potion_index"))
            return Error("discard_potion requires 'potion_index'");

        var idx = Convert.ToInt32(args["potion_index"]);
        var potionsList = player.Potions?.ToList() ?? new();
        if (idx < 0 || idx >= potionsList.Count) return Error($"Invalid potion index {idx}");
        var potion = potionsList[idx];
        if (potion == null) return Error($"No potion at index {idx}");
        if (!player.CanUseOrRemovePotions)
            return Error("当前事件期间无法丢弃药水");

        MegaCrit.Sts2.Core.Commands.PotionCmd.Discard(potion).GetAwaiter().GetResult();
        _syncCtx.Pump();
        return DetectDecisionPoint();
    }

    private Dictionary<string, object?> DoChooseOption(Player player, Dictionary<string, object?>? args)
    {
        if (args == null || !args.ContainsKey("option_index"))
            return Error("choose_option requires 'option_index'");

        var optionIndex = Convert.ToInt32(args["option_index"]);
        Log($"Choosing option {optionIndex}");

        // Dispatch based on ROOM TYPE (not event state) to avoid cross-contamination
        if (_runState?.CurrentRoom is RestSiteRoom restSiteRoom)
        {
            var restOpts = restSiteRoom.Options;
            if (restOpts == null || optionIndex < 0 || optionIndex >= restOpts.Count)
                return Error($"Invalid rest site option index {optionIndex}");
            if (!restOpts[optionIndex].IsEnabled)
                return Error("该休息处选项当前不可用");

            Log($"Rest site: choosing option {optionIndex} ({restOpts[optionIndex].OptionId})");
            try
            {
                var task = Task.Run(() => RunManager.Instance.RestSiteSynchronizer.ChooseLocalOption(optionIndex));
                for (int i = 0; i < 100; i++)
                {
                    _syncCtx.Pump();
                    if (_cardSelector.HasPending || _cardSelector.HasPendingReward || _pendingBundles != null) break;
                    if (task.IsCompleted) break;
                    Thread.Sleep(10);
                }
                if (_cardSelector.HasPending || _cardSelector.HasPendingReward || _pendingBundles != null)
                {
                    WaitForActionExecutor();
                    return DetectDecisionPoint();
                }
                if (!task.IsCompleted) task.Wait(2000);
                _syncCtx.Pump();
            }
            catch (Exception ex)
            {
                Log($"Rest site ChooseLocalOption failed: {ex.Message}");
            }

            DrainCustomPotionRewards();
            if (!HasAnyPendingPrompt && _pendingCardReward == null && _pendingPotionRewards.Count == 0)
            {
                Log("Rest site: option chosen (non-prompt), waiting for action then forcing to map");
                WaitForActionExecutor();
                _syncCtx.Pump();
                Thread.Sleep(200);
                _syncCtx.Pump();
                WaitForActionExecutor();
                DrainCustomPotionRewards();
                // Re-check in case DreamCatcher or another HealRestSiteOption reward yielded during wait
                if (!HasAnyPendingPrompt && _pendingCardReward == null && _pendingPotionRewards.Count == 0)
                {
                    // MiniatureTent leaves remaining rest-site options enabled for another pick!
                    if (restSiteRoom.Options != null && restSiteRoom.Options.Any(o => o.IsEnabled))
                        return RestSiteState(restSiteRoom);
                    ForceToMap();
                    return MapSelectState();
                }
            }
        }
        else if (_runState?.CurrentRoom is EventRoom)
        {
            if (_pendingEventOptionTask != null)
                return DetectDecisionPoint();

            var eventSync = RunManager.Instance.EventSynchronizer;
            var localEvent = eventSync?.GetLocalEvent();
            if (localEvent != null && !localEvent.IsFinished)
            {
                var options = localEvent.CurrentOptions;
                if (options != null && optionIndex >= 0 && optionIndex < options.Count)
                {
                    if (options[optionIndex].IsLocked)
                        return Error("该事件选项已锁定，无法选择");
                    _pendingEventOptionTask = Task.Run(() => options[optionIndex].Chosen());
                }

                // Note: do NOT force-finish on `optCountAfter == optCountBefore`. Events can
                // legitimately stay interactive with the same option count (Slippery Bridge
                // Hold On loops until Overcome is chosen, #59). Trust IsFinished and let the
                // next DetectDecisionPoint return the current options for the next choice.
            }
        }

        WaitForActionExecutor();
        return DetectDecisionPoint();
    }


    // v0.114 起 CardSelectCmd.UseSelector 被移除。旧的 UseSelector 是静态注册，
    // 等价物是同样静态的 CardSelectorStack.SetTestSelector —— 注意不能用
    // UseLocalSelector，因为 CardSelectCmd.GetSelector() 只查 test selector。
    private static System.IDisposable? _cardSelectorScope;

    private void InstallCardSelector()
    {
        if (_cardSelectorScope == null)
            _cardSelectorScope = MegaCrit.Sts2.Core.CardSelection.CardSelectorStack.SetTestSelector(_cardSelector);
    }

    private Dictionary<string, object?> DoLeaveRoom(Player player)
    {
        Log("Leaving room");
        // MerchantRoom.Exit() skips OnMerchantExited() in TestMode; clean up explicitly.
        if (_runState?.CurrentRoom is MerchantRoom)
        {
            try { RunManager.Instance.MerchantSynchronizer.OnMerchantExited(); } catch { }
        }
        else if (_runState?.CurrentRoom is RestSiteRoom)
        {
            try { RunManager.Instance.RestSiteSynchronizer.BeforeLocalRestSiteExited(); } catch { }
        }
        else if (IsInFakeMerchantEvent(out var fm) && fm != null)
        {
            _fakeMerchantLeft = true;
            try { RunManager.Instance.MerchantSynchronizer.OnMerchantExited(); } catch { }
            try
            {
                var setFin = typeof(EventModel).GetMethod("SetEventFinished",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                setFin?.Invoke(fm, new object[] { new LocString("events", "FAKE_MERCHANT.title") });
            }
            catch { }
        }
        try { RunManager.Instance.ProceedFromTerminalRewardsScreen(); }
        catch { }
        _syncCtx.Pump();
        WaitForActionExecutor();

        // If still in a non-combat room, force to map
        var room = _runState?.CurrentRoom;
        if (room is RestSiteRoom || room is MerchantRoom || room is EventRoom || room is TreasureRoom)
        {
            Log("Force leaving non-combat room to map");
            try
            {
                RunManager.Instance.EnterRoom(new MapRoom()).GetAwaiter().GetResult();
                _syncCtx.Pump();
                WaitForActionExecutor();
            }
            catch (Exception ex) { Log($"Force leave: {ex.Message}"); }
        }
        return DetectDecisionPoint();
    }

    /// <summary>
    /// Headless mode skips Godot transition callbacks that normally trigger between-act healing
    /// (AncientEventModel.BeforeEventStarted). Replicates the original sts2.dll formula:
    ///   healAmount = MaxHp - CurrentHp  (i.e. heal to full)
    ///   if Ascension >= 2: healAmount *= 0.8
    /// No-op if the engine already healed (missingHp &lt;= 0), so this is safe alongside any
    /// future engine path that does fire the callback.
    /// Adapted from PR #83 commit cf75bec by @tianyumyum.
    /// </summary>
    private void HealBetweenActs()
    {
        if (_runState == null) return;
        var player = _runState.Players[0];
        if (player.Creature == null) return;

        var currentHp = player.Creature.CurrentHp;
        var maxHp = player.Creature.MaxHp;
        var missingHp = maxHp - currentHp;
        if (missingHp <= 0) return;

        decimal healAmount = missingHp;
        if (RunManager.Instance.HasAscension((AscensionLevel)2))
            healAmount *= 0.8m;

        var newHp = currentHp + (int)Math.Ceiling(healAmount);
        if (newHp > maxHp) newHp = maxHp;
        SetField(player.Creature, "_currentHp", newHp);
        Log($"Between-act heal: {currentHp} → {newHp} (missing={missingHp}, ascension2+={RunManager.Instance.HasAscension((AscensionLevel)2)})");
    }

    private void EnterActAncientIfPresent()
    {
        if (_runState == null) return;
        var sp = _runState.Map?.StartingMapPoint;
        if (sp != null && sp.PointType == MapPointType.Ancient && _runState.CurrentRoom is MapRoom)
        {
            Log($"Entering Act {_runState.CurrentActIndex + 1} Ancient at ({sp.coord.col},{sp.coord.row})");
            RunManager.Instance.EnterMapCoord(sp.coord).GetAwaiter().GetResult();
            _syncCtx.Pump();
            WaitForActionExecutor();
        }
        else
        {
            // Fallback between-act heal only when no Ancient room was entered
            // (AncientEventModel.BeforeEventStarted already performs the authentic heal).
            HealBetweenActs();
        }
    }

    private Dictionary<string, object?> AdvanceAfterBossDefeat()
    {
        if (_runState == null) return GameOverState(true);
        bool isFinalAct = _runState.CurrentActIndex >= (_runState.Acts?.Count ?? 3) - 1;
        Log(isFinalAct
            ? $"Final boss defeated (Act {_runState.CurrentActIndex + 1}), entering TheArchitect epilogue"
            : $"Boss defeated (Act {_runState.CurrentActIndex + 1}), entering next act");
        try
        {
            RunManager.Instance.EnterNextAct().GetAwaiter().GetResult();
            _syncCtx.Pump();
            WaitForActionExecutor();
            if (isFinalAct)
            {
                if (RunManager.Instance.IsGameOver) return GameOverState(true);
                if (_runState.CurrentRoom is EventRoom) return DetectDecisionPoint();
                return GameOverState(true);
            }
            EnterActAncientIfPresent();
        }
        catch (Exception ex)
        {
            Log($"AdvanceAfterBossDefeat: {ex.Message}");
            if (isFinalAct) return GameOverState(true);
        }
        return DetectDecisionPoint();
    }

    private bool IsAtFirstOfDoubleBoss()
    {
        var map = _runState?.Map;
        var cur = _runState?.CurrentMapCoord;
        if (map?.SecondBossMapPoint == null || !cur.HasValue) return false;
        return cur.Value.col == map.BossMapPoint.coord.col && cur.Value.row == map.BossMapPoint.coord.row;
    }

    private string ResolveBossTitle(string bossIdEntry)
    {
        var encTitle = _loc.Encounter(bossIdEntry);
        if (!string.IsNullOrEmpty(encTitle) && encTitle != bossIdEntry + ".title")
            return encTitle;
        var monsterKey = bossIdEntry.EndsWith("_BOSS") ? bossIdEntry[..^5] : bossIdEntry;
        if (monsterKey == "THE_KIN") monsterKey = "KIN_PRIEST";
        return _loc.Monster(monsterKey);
    }

    private Dictionary<string, object?> DoProceed(Player player)
    {
        Log("Proceeding");

        // Check if we need to move to next act (boss defeated)
        var room = _runState?.CurrentRoom;
        if (room is CombatRoom combatRoom && combatRoom.RoomType == RoomType.Boss)
        {
            if (combatRoom.IsPreFinished || !CombatManager.Instance.IsInProgress)
            {
                if (IsAtFirstOfDoubleBoss())
                {
                    Log("First of Double Boss defeated (proceed), returning to map for second boss");
                    ForceToMap();
                    return MapSelectState();
                }
                return AdvanceAfterBossDefeat();
            }
        }

        RunManager.Instance.ProceedFromTerminalRewardsScreen();
        WaitForActionExecutor();
        return DetectDecisionPoint();
    }

    #endregion

    #region Decision Point Detection

    private Dictionary<string, object?> DetectDecisionPoint()
    {
        if (_runState == null)
            return Error("No run in progress");

        WaitForEventOption();
        WaitForBackgroundRewardTask();
        DrainCustomPotionRewards();

        var player = _runState.Players[0];

        // Check authoritative RunManager.OnEnded result BEFORE Creature.IsDead,
        // because RunManager.WinRun() intentionally calls GuaranteeKillAllPlayers() after OnEnded(isVictory: true)!
        if (LocPatches.RunEndedFlag)
        {
            return GameOverState(LocPatches.RunEndedVictory);
        }

        // Check game over (death)
        if (player.Creature != null && player.Creature.IsDead)
        {
            return GameOverState(false);
        }

        // Check active Crystal Sphere minigame (captured by Harmony prefix on NCrystalSphereScreen.ShowScreen)
        if (ActiveCrystalSphere != null && !ActiveCrystalSphere.IsFinished)
        {
            return CrystalSphereState(player, ActiveCrystalSphere);
        }

        // Check if there's a pending bundle selection (Scroll Boxes: pick 1 of N packs)
        if (_pendingBundles != null && _pendingBundleTcs != null && !_pendingBundleTcs.Task.IsCompleted)
        {
            var bundles = _pendingBundles.Select((bundle, i) => new Dictionary<string, object?>
            {
                ["index"] = i,
                ["cards"] = bundle.Select(card =>
                {
                    var stats = new Dictionary<string, object?>();
                    try { foreach (var dv in card.DynamicVars.Values) stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }
                    var bkws = card.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                    var bcard = new Dictionary<string, object?>
                    {
                        ["name"] = _loc.Card(card.Id.Entry),
                        ["cost"] = card.EnergyCost?.GetResolved() ?? 0,
                        ["type"] = card.Type.ToString(),
                        ["rarity"] = card.Rarity.ToString(),
                        ["upgraded"] = card.IsUpgraded,
                        ["upgrade_level"] = card.CurrentUpgradeLevel,
                        ["description"] = _loc.Bilingual("cards", card.Id.Entry + ".description"),
                        ["stats"] = stats.Count > 0 ? stats : null,
                        ["keywords"] = bkws?.Count > 0 ? bkws : null,
                    };
                    AttachCardExtras(bcard, card, false);
                    return bcard;
                }).ToList(),
            }).ToList();

            return new Dictionary<string, object?>
            {
                ["type"] = "decision",
                ["decision"] = "bundle_select",
                ["context"] = RunContext(),
                ["bundles"] = bundles,
                ["player"] = PlayerSummary(player),
            };
        }

        // Check if there's a pending card reward from event (GetSelectedCardReward blocking)
        if (_cardSelector.HasPendingReward)
        {
            var rewardCards = _cardSelector.PendingRewardCards!;
            var cards = rewardCards.Select((cr, i) =>
            {
                var stats = new Dictionary<string, object?>();
                try { foreach (var dv in cr.Card.DynamicVars.Values) stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }
                var rrkws = cr.Card.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                var rcard = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["id"] = cr.Card.Id.ToString(),
                    ["name"] = _loc.Card(cr.Card.Id.Entry),
                    ["cost"] = cr.Card.EnergyCost?.GetResolved() ?? 0,
                    ["type"] = cr.Card.Type.ToString(),
                    ["rarity"] = cr.Card.Rarity.ToString(),
                    ["upgraded"] = cr.Card.IsUpgraded,
                    ["upgrade_level"] = cr.Card.CurrentUpgradeLevel,
                    ["description"] = _loc.Bilingual("cards", cr.Card.Id.Entry + ".description"),
                    ["stats"] = stats.Count > 0 ? stats : null,
                    ["keywords"] = rrkws?.Count > 0 ? rrkws : null,
                    ["after_upgrade"] = GetUpgradedInfo(cr.Card),
                };
                AttachCardExtras(rcard, cr.Card, false);
                return rcard;
            }).ToList();

            var evAlts = ExportCardRewardAlternatives(_cardSelector.PendingRewardAlternatives);
            return new Dictionary<string, object?>
            {
                ["type"] = "decision",
                ["decision"] = "card_reward",
                ["context"] = RunContext(),
                ["cards"] = cards,
                ["alternatives"] = evAlts.Count > 0 ? evAlts : null,
                ["can_skip"] = _cardSelector.PendingRewardCanSkip,
                ["from_event"] = true,
                ["player"] = PlayerSummary(_runState!.Players[0]),
            };
        }

        // Check if there's a pending card selection (upgrade, remove, transform, start-of-turn powers)
        checkCardSelect:
        if (_cardSelector.HasPending && _cardSelector.PendingOptions != null)
        {
            var baseTransformRng = CloneActiveTransformRng(player).ToSerializable();
            var opts = _cardSelector.PendingOptions.Select((card, i) =>
            {
                var stats = new Dictionary<string, object?>();
                try { foreach (var dv in card.DynamicVars.Values) stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }
                var selkws = card.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                var afterTransform = PredictSingleTransform(card, new Rng(baseTransformRng));
                var scard = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["id"] = card.Id.ToString(),
                    ["name"] = _loc.Card(card.Id.Entry),
                    ["cost"] = card.EnergyCost?.GetResolved() ?? 0,
                    ["type"] = card.Type.ToString(),
                    ["rarity"] = card.Rarity.ToString(),
                    ["upgraded"] = card.IsUpgraded,
                    ["upgrade_level"] = card.CurrentUpgradeLevel,
                    ["stats"] = stats.Count > 0 ? stats : null,
                    ["description"] = _loc.Bilingual("cards", card.Id.Entry + ".description"),
                    ["keywords"] = selkws?.Count > 0 ? selkws : null,
                    ["after_upgrade"] = GetUpgradedInfo(card),
                    ["after_transform"] = afterTransform,
                };
                AttachCardExtras(scard, card, false);
                return scard;
            }).ToList();

            string? promptText = null;
            var promptLoc = _cardSelector.PendingPromptLoc;
            if (promptLoc != null)
            {
                try
                {
                    var localized = _loc.Bilingual(promptLoc.LocTable, promptLoc.LocEntryKey);
                    if (!string.IsNullOrEmpty(localized) && localized != promptLoc.LocEntryKey)
                    {
                        var pVars = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                        {
                            ["Amount"] = _cardSelector.PendingMaxSelect.ToString(),
                            ["Min"] = _cardSelector.PendingMinSelect.ToString(),
                            ["Max"] = _cardSelector.PendingMaxSelect.ToString(),
                        };
                        if (promptLoc.Variables != null)
                        {
                            foreach (var kv in promptLoc.Variables)
                            {
                                if (kv.Value is MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar dv)
                                    pVars[kv.Key] = ((int)dv.BaseValue).ToString();
                                else if (kv.Value != null)
                                    pVars[kv.Key] = kv.Value.ToString() ?? "";
                            }
                        }
                        foreach (var kv in pVars)
                            localized = localized.Replace("{" + kv.Key + "}", kv.Value);
                        promptText = localized;
                    }
                }
                catch { }
            }
            if (string.IsNullOrEmpty(promptText) && !string.IsNullOrEmpty(_cardSelector.PendingPrompt))
                promptText = _cardSelector.PendingPrompt;

            return new Dictionary<string, object?>
            {
                ["type"] = "decision",
                ["decision"] = "card_select",
                ["context"] = RunContext(),
                ["cards"] = opts,
                ["min_select"] = _cardSelector.PendingMinSelect,
                ["max_select"] = _cardSelector.PendingMaxSelect,
                ["can_skip"] = _cardSelector.PendingMinSelect == 0,
                ["prompt"] = promptText,
                ["player"] = PlayerSummary(player),
            };
        }

        // Check if there's a pending card reward or uncollected full-slot potion reward
        if (_pendingCardReward != null || _pendingPotionRewards.Count > 0)
        {
            return CardRewardState(player, _runState.CurrentRoom as CombatRoom);
        }

        // Check if RunManager reports game over (victory)
        if (RunManager.Instance.IsGameOver)
        {
            return GameOverState(true);
        }

        var room = _runState.CurrentRoom;

        // Map room — need to select a node
        if (room is MapRoom || room == null)
        {
            return MapSelectState();
        }

        // Combat room
        if (room is CombatRoom combatRoom)
        {
            // With Task.Yield() patched, combat init should be synchronous
            _syncCtx.Pump();
            WaitForActionExecutor();

            // Re-check for pending card selections AFTER pump (BUG-024: start-of-turn effects
            // like Tools of Trade create card selections during Pump, AFTER the initial HasPending check)
            if (_cardSelector.HasPending && _cardSelector.PendingOptions != null)
            {
                goto checkCardSelect;  // Jump back to card_select handling
            }

            if (CombatManager.Instance.IsInProgress && IsPlayPhase())
            {
                return CombatPlayState(player);
            }
            if (!CombatManager.Instance.IsInProgress || (player.Creature != null && player.Creature.IsDead))
            {
                // Guard against combat init exceptions (e.g. MissingMethodException in AfterAddedToRoom):
                // If combat never finished (IsPreFinished=false) while player and enemies are still alive,
                // never fall through to DetectPostCombatState and award a fake boss/combat victory.
                if (!CombatManager.Instance.IsInProgress && !combatRoom.IsPreFinished &&
                    (player.Creature == null || !player.Creature.IsDead) &&
                    combatRoom.CombatState?.Enemies?.Any(e => e.IsAlive) == true)
                {
                    var encId = combatRoom.Encounter?.Id?.Entry ?? "unknown";
                    Log($"CRITICAL: Combat '{encId}' aborted before finishing (IsInProgress=false, IsPreFinished=false, alive enemies remain)");
                    return Error($"Combat '{encId}' failed to start or aborted abnormally while enemies are still alive.");
                }
                return DetectPostCombatState(player, combatRoom);
            }
            // Fallback: brief wait
            for (int i = 0; i < 20; i++)
            {
                _syncCtx.Pump();
                Thread.Sleep(5);
                if (IsPlayPhase()) return CombatPlayState(player);
                if (!CombatManager.Instance.IsInProgress) return DetectPostCombatState(player, combatRoom);
            }
            return CombatPlayState(player);
        }

        // Event room
        if (room is EventRoom eventRoom)
        {
            return EventChoiceState(eventRoom);
        }

        // Rest site
        if (room is RestSiteRoom restRoom)
        {
            return RestSiteState(restRoom);
        }

        // Merchant/Shop
        if (room is MerchantRoom merchantRoom)
        {
            return ShopState(merchantRoom, player);
        }

        // Treasure room
        if (room is TreasureRoom treasureRoom)
        {
            return TreasureState(treasureRoom);
        }

        // Fallback
        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "unknown",
            ["context"] = RunContext(),
            ["room_type"] = room?.GetType().Name,
            ["message"] = "Unknown room type or state",
        };
    }

    private Dictionary<string, object?> MapSelectState()
    {
        var map = _runState?.Map;
        if (map == null)
        {
            Log("Map is null, generating...");
            try
            {
                RunManager.Instance.GenerateMap().GetAwaiter().GetResult();
                _syncCtx.Pump();
                map = _runState?.Map;
            }
            catch (Exception ex)
            {
                Log($"GenerateMap failed: {ex.Message}");
            }
            if (map == null)
                return Error("No map available");
        }
        var currentCoord = _runState!.CurrentMapCoord;

        List<Dictionary<string, object?>> choices;
        if (currentCoord.HasValue)
        {
            var currentPoint = map.GetPoint(currentCoord.Value);
            if (currentPoint == null)
            {
                Log($"GetPoint returned null for coord ({currentCoord.Value.col},{currentCoord.Value.row}), falling back to start");
                // Current coord is invalid (stale after forced room transition); treat as no position
                choices = new List<Dictionary<string, object?>>();
                var sp = map.StartingMapPoint;
                if (sp?.Children != null)
                {
                    foreach (var child in sp.Children)
                    {
                        choices.Add(new Dictionary<string, object?>
                        {
                            ["col"] = (int)child.coord.col,
                            ["row"] = (int)child.coord.row,
                            ["type"] = child.PointType.ToString(),
                        });
                    }
                }
            }
            else
            {
                var directChildren = new HashSet<MapCoord>(
                    (currentPoint.Children ?? Enumerable.Empty<MapPoint>()).Select(c => c.coord));
                List<MapPoint> travelable;
                try
                {
                    travelable = MapTravel.GetTravelablePointsFrom(_runState, currentPoint)?.ToList()
                        ?? new List<MapPoint>();
                }
                catch
                {
                    travelable = new List<MapPoint>();
                }
                if (travelable.Count == 0)
                    travelable = (currentPoint.Children ?? Enumerable.Empty<MapPoint>()).ToList();

                choices = travelable
                    .OrderBy(p => p.coord.col)
                    .Select(child => new Dictionary<string, object?>
                    {
                        ["col"] = (int)child.coord.col,
                        ["row"] = (int)child.coord.row,
                        ["type"] = child.PointType.ToString(),
                        ["is_free_travel"] = !directChildren.Contains(child.coord),
                    })
                    .ToList();
            }
        }
        else
        {
            // Starting point — if Act starts with an Ancient node, it MUST be entered first
            // (cannot skip Act 2/3 Ancient straight into row 1 nodes).
            var startPoint = map.StartingMapPoint;
            choices = new List<Dictionary<string, object?>>
            {
                new()
                {
                    ["col"] = (int)startPoint.coord.col,
                    ["row"] = (int)startPoint.coord.row,
                    ["type"] = startPoint.PointType.ToString(),
                }
            };
            if (startPoint.PointType != MapPointType.Ancient && startPoint.Children != null)
            {
                foreach (var child in startPoint.Children)
                {
                    choices.Add(new Dictionary<string, object?>
                    {
                        ["col"] = (int)child.coord.col,
                        ["row"] = (int)child.coord.row,
                        ["type"] = child.PointType.ToString(),
                    });
                }
            }
        }

        var treasureLootNow = _lastTreasureLoot;
        _lastTreasureLoot = null;

        bool freeTravel = false;
        int? freeTravelCharges = null;
        try
        {
            freeTravel = MegaCrit.Sts2.Core.Hooks.Hook.ShouldAllowFreeTravel(_runState);
            if (freeTravel)
            {
                var boots = _runState.Players[0]?.Relics?.OfType<WingedBoots>().FirstOrDefault(b => !b.IsUsedUp);
                if (boots != null) freeTravelCharges = boots.DisplayAmount;
            }
        }
        catch { }

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "map_select",
            ["context"] = RunContext(),
            ["choices"] = choices,
            ["free_travel"] = freeTravel,
            ["free_travel_charges"] = freeTravelCharges,
            ["treasure_loot"] = treasureLootNow,
            ["player"] = PlayerSummary(_runState!.Players[0]),
            ["act"] = _runState.CurrentActIndex + 1,
            ["act_name"] = _loc.Act(_runState.Act?.Id.Entry ?? "OVERGROWTH"),
            ["floor"] = _runState.ActFloor,
        };
    }

    private Dictionary<string, object?> CombatPlayState(Player player)
    {
        var pcs = player.PlayerCombatState;
        var combatState = CombatManager.Instance.DebugOnlyGetState();

        // Track last known HP for accurate game_over reporting (BUG-005)
        if (player.Creature != null && player.Creature.CurrentHp > 0)
            _lastKnownHp = player.Creature.CurrentHp;

        // Alive enemies in the same order play_card's AnyEnemy targeting uses, so
        // damage_by_target[i].target_index aligns with the target_index clients pass.
        var aliveEnemiesForTargeting = combatState?.Enemies?
            .Where(e => e != null && e.IsAlive).ToList() ?? new();

        var hand = pcs?.Hand?.Cards?.Select((c, i) =>
        {
            // Export the *currently resolved* stat values, not the card base: refresh the
            // DynamicVar previews (mirrors NCard.UpdateVisuals) so damage reflects Strength/Weak,
            // block reflects Frail, calculateddamage reflects current Block, etc. ClearPreview
            // resets PreviewValue to BaseValue, and only damage/block/calculated vars override it,
            // so reading PreviewValue uniformly is safe. Issues #65 #69 #70 #71 #74 #75.
            var stats = new Dictionary<string, object?>();
            try
            {
                c.DynamicVars.ClearPreview();
                c.UpdateDynamicVarPreview(
                    MegaCrit.Sts2.Core.Entities.Cards.CardPreviewMode.Normal,
                    c.CurrentTarget, c.DynamicVars);
                foreach (var dv in c.DynamicVars.Values)
                {
                    stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv, true);
                }
                // Restore the live card to base state. UpdateDynamicVarPreview mutates the
                // card's preview (and for self-cost cards like Momentum Strike, leaving it in
                // preview state corrupts the subsequent PlayCardAction — card stays in hand).
                c.DynamicVars.ClearPreview();
            }
            catch { }

            // Per-target resolved damage for attack cards: the scalar `stats` above use the
            // card's CurrentTarget, but a single value can't capture target-specific modifiers
            // (Vulnerable #60, Slow #77) or conditional hit counts (Dismantle #78, X-cost
            // Whirlwind #82). Re-run the preview per enemy via MultiCreatureTargeting, the same
            // path the game uses to draw multi-target previews, and read the resolved vars.
            List<Dictionary<string, object?>>? damageByTarget = null;
            if (c.Type == CardType.Attack && aliveEnemiesForTargeting.Count > 0
                && (c.TargetType == TargetType.AnyEnemy || c.TargetType == TargetType.AllEnemies))
            {
                damageByTarget = new List<Dictionary<string, object?>>();
                for (int ti = 0; ti < aliveEnemiesForTargeting.Count; ti++)
                {
                    var tgt = aliveEnemiesForTargeting[ti];
                    try
                    {
                        c.DynamicVars.ClearPreview();
                        c.UpdateDynamicVarPreview(
                            MegaCrit.Sts2.Core.Entities.Cards.CardPreviewMode.MultiCreatureTargeting,
                            tgt, c.DynamicVars);
                        var tstats = new Dictionary<string, object?>();
                        foreach (var dv in c.DynamicVars.Values)
                            tstats[dv.Name.ToLowerInvariant()] = (int)dv.PreviewValue;

                        // Per-hit damage = calculateddamage (override cards) or damage.
                        int? perHit = tstats.TryGetValue("calculateddamage", out var cdv) && cdv is int cdi && cdi > 0
                            ? cdi
                            : (tstats.TryGetValue("damage", out var dv2) && dv2 is int di ? di : (int?)null);
                        // Hit count: explicit `repeat` var if present, else for X-cost attacks
                        // the hit count is the current X (= available energy), e.g. Whirlwind (#82).
                        int repeat = tstats.TryGetValue("repeat", out var rv) && rv is int ri && ri > 0 ? ri : 1;
                        if (repeat == 1 && c.EnergyCost?.CostsX == true && pcs != null)
                            repeat = pcs.Energy;
                        // Dismantle hits twice when the target is Vulnerable (#78). The doubled
                        // hit count lives in Dismantle.OnPlay, not in any DynamicVar preview or
                        // the Hook.ModifyAttackHitCount path (which needs an AttackCommand we
                        // don't have at preview time), so it's special-cased by card entry.
                        if (repeat == 1 && c.Id.Entry == "DISMANTLE" && tgt.Powers != null
                            && tgt.Powers.Any(p => p?.Id.Entry == "VULNERABLE_POWER"))
                            repeat = 2;

                        var row = new Dictionary<string, object?>
                        {
                            ["target_index"] = ti,
                            ["name"] = _loc.Monster(tgt.Monster?.Id.Entry ?? "UNKNOWN"),
                        };
                        if (perHit != null) row["damage"] = perHit;
                        if (repeat > 1)
                        {
                            row["repeat"] = repeat;
                            if (perHit != null) row["total_damage"] = perHit * repeat;
                        }
                        damageByTarget.Add(row);
                    }
                    catch { }
                    finally { c.DynamicVars.ClearPreview(); }
                }
            }

            // Use CurrentStarCost (combat-modified) for UI/can_play; BaseStarCost ignores temporary reductions.
            var starCost = c.CurrentStarCost;
            var cardInfo = new Dictionary<string, object?>
            {
                ["index"] = i,
                ["id"] = c.Id.ToString(),
                ["name"] = _loc.Card(c.Id.Entry),
                ["cost"] = c.EnergyCost?.GetResolved() ?? 0,
                ["type"] = c.Type.ToString(),
                ["rarity"] = c.Rarity.ToString(),
                ["upgraded"] = c.IsUpgraded,
                ["upgrade_level"] = c.CurrentUpgradeLevel,
                ["can_play"] = c.CanPlay(out _, out _),
                ["target_type"] = c.TargetType.ToString(),
                ["stats"] = stats.Count > 0 ? stats : null,
                ["description"] = _loc.Bilingual("cards", c.Id.Entry + ".description"),
            };
            if (starCost > 0)
            {
                cardInfo["star_cost"] = starCost;
                // BUG-007: Override can_play for star-cost cards when player lacks stars
                if (pcs != null && pcs.Stars < starCost)
                    cardInfo["can_play"] = false;
            }
            var kws = c.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
            if (kws?.Count > 0) cardInfo["keywords"] = kws;
            AttachCardExtras(cardInfo, c, true);
            if (damageByTarget != null && damageByTarget.Count > 0)
                cardInfo["damage_by_target"] = damageByTarget;
            return cardInfo;
        }).ToList() ?? new();

        var playerCreatures = combatState?.PlayerCreatures?.ToList();

        var enemies = combatState?.Enemies?
            .Where(e => e != null && e.IsAlive)
            .Select((e, i) =>
            {
                // Extract detailed intent info
                var intents = new List<Dictionary<string, object?>>();
                try
                {
                    if (e.Monster?.NextMove?.Intents != null)
                    {
                        foreach (var intent in e.Monster.NextMove.Intents)
                        {
                            var intentInfo = new Dictionary<string, object?>
                            {
                                ["type"] = intent.IntentType.ToString(),
                            };
                            // Get damage for attack intents
                            if (intent is MegaCrit.Sts2.Core.MonsterMoves.Intents.AttackIntent atk && playerCreatures != null)
                            {
                                try
                                {
                                    // For multi-hit attacks, expose per-hit `damage` (matching the
                                    // game's intent description, which pairs GetSingleDamage with
                                    // Repeat) plus an explicit `total_damage`. Reporting the total in
                                    // `damage` while also reporting `hits` let clients compute
                                    // damage*hits and double-count incoming damage (#67).
                                    var hits = atk.Repeats;
                                    if (hits > 1)
                                    {
                                        intentInfo["damage"] = atk.GetSingleDamage(playerCreatures, e);
                                        intentInfo["hits"] = hits;
                                        intentInfo["total_damage"] = atk.GetTotalDamage(playerCreatures, e);
                                    }
                                    else
                                    {
                                        intentInfo["damage"] = atk.GetTotalDamage(playerCreatures, e);
                                    }
                                }
                                catch { }
                            }
                            intents.Add(intentInfo);
                        }
                    }
                }
                catch { }

                // Enemy powers
                var ePowers = e.Powers?.Select(pw => new Dictionary<string, object?>
                {
                    ["id"] = pw.Id.Entry,
                    ["name"] = _loc.Power(pw.Id.Entry),
                    ["description"] = _loc.Bilingual("powers", pw.Id.Entry + ".description"),
                    ["amount"] = pw.Amount,
                }).ToList();

                // Exact delayed-kill calculations directly from sts2.dll (Poison & Doom)
                int poisonDmg = 0;
                int doomAmt = 0;
                bool isDoomed = false;
                try
                {
                    var poison = e.GetPower<PoisonPower>();
                    if (poison != null) poisonDmg = poison.CalculateTotalDamageNextTurn();
                }
                catch { }
                try
                {
                    var doom = e.GetPower<DoomPower>();
                    if (doom != null)
                    {
                        doomAmt = doom.Amount;
                        isDoomed = DoomPower.GetDoomedCreatures(new[] { e }).Count > 0;
                    }
                }
                catch { }
                bool poisonLethal = poisonDmg > 0 && poisonDmg >= e.CurrentHp;
                bool doomLethal = isDoomed || (doomAmt > 0 && (e.CurrentHp - poisonDmg) <= doomAmt);

                var enemyDict = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = _loc.Monster(e.Monster?.Id.Entry ?? "UNKNOWN"),
                    ["hp"] = e.CurrentHp,
                    ["max_hp"] = e.MaxHp,
                    ["block"] = e.Block,
                    ["intents"] = intents.Count > 0 ? intents : null,
                    ["intends_attack"] = e.Monster?.IntendsToAttack ?? false,
                    ["powers"] = ePowers?.Count > 0 ? ePowers : null,
                };
                if (poisonDmg > 0) enemyDict["poison_damage"] = poisonDmg;
                if (doomAmt > 0) enemyDict["doom_amount"] = doomAmt;
                if (poisonLethal) enemyDict["poison_lethal"] = true;
                if (doomLethal) enemyDict["doom_lethal"] = true;
                return enemyDict;
            }).ToList() ?? new();

        // Player powers/buffs
        var playerPowers = player.Creature?.Powers?.Select(pw => new Dictionary<string, object?>
        {
            ["name"] = _loc.Power(pw.Id.Entry),
            ["description"] = _loc.Bilingual("powers", pw.Id.Entry + ".description"),
            ["amount"] = pw.Amount,
        }).ToList();

        var rng = player.RunState.Rng.CombatTargets.ToSerializable();
        var result = new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "combat_play",
            ["target_rng"] = $"{rng.counter}:{rng.state0}:{rng.state1}:{rng.state2}:{rng.state3}",
            ["context"] = RunContext(),
            ["round"] = combatState?.RoundNumber ?? 0,
            ["energy"] = pcs?.Energy ?? 0,
            ["max_energy"] = pcs?.MaxEnergy ?? 0,
            ["hand"] = hand,
            ["enemies"] = enemies,
            ["player"] = PlayerSummary(player),
            ["player_powers"] = playerPowers?.Count > 0 ? playerPowers : null,
            ["draw_pile_count"] = pcs?.DrawPile?.Cards?.Count ?? 0,
            ["discard_pile_count"] = pcs?.DiscardPile?.Cards?.Count ?? 0,
            ["exhaust_pile_count"] = pcs?.ExhaustPile?.Cards?.Count ?? 0,
        };

        // Character-specific mechanics
        try
        {
            // Defect: Orbs
            var orbQueue = pcs?.OrbQueue;
            if (orbQueue?.Orbs?.Count > 0)
            {
                result["orbs"] = orbQueue.Orbs.Select((orb, i) => new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = _loc.Bilingual("orbs", orb.Id.Entry + ".title"),
                    ["type"] = orb.GetType().Name.Replace("Orb", ""),
                    ["passive"] = (int)orb.PassiveVal,
                    ["evoke"] = (int)orb.EvokeVal,
                }).ToList();
                result["orb_slots"] = orbQueue.Capacity;
            }

            // Regent: Stars
            if (pcs != null && pcs.Stars >= 0 && player.Character?.Id.Entry == "REGENT")
            {
                result["stars"] = pcs.Stars;
            }

            // Necrobinder: Osty (minion)
            var osty = player.Osty;
            if (osty != null)
            {
                result["osty"] = new Dictionary<string, object?>
                {
                    ["name"] = _loc.Monster(osty.Monster?.Id.Entry ?? "OSTY"),
                    ["hp"] = osty.CurrentHp,
                    ["max_hp"] = osty.MaxHp,
                    ["block"] = osty.Block,
                    ["alive"] = osty.IsAlive,
                };
            }
            else if (player.Character?.Id.Entry == "NECROBINDER")
            {
                result["osty"] = new Dictionary<string, object?> { ["alive"] = false };
            }

            // Fool: Arrows
            var arrows = pcs?.Arrows;
            if (arrows != null && arrows.Count > 0)
            {
                result["arrows"] = arrows.Select((a, i) => new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["available"] = a.IsAvailable,
                    ["status"] = a.Status.ToString(),
                }).ToList();
                result["available_arrows"] = pcs!.AvailableArrowCount;
                result["arrow_slots"] = arrows.Count;
            }
        }
        catch (Exception ex)
        {
            Log($"Character-specific data: {ex.Message}");
        }

        return result;
    }

    private static void FlattenRewards(IEnumerable<Reward> source, List<Reward> dest)
    {
        foreach (var r in source)
        {
            if (r is LinkedRewardSet lrs)
                FlattenRewards(lrs.Rewards, dest);
            else
                dest.Add(r);
        }
    }

    private Dictionary<string, object?> DetectPostCombatState(Player player, CombatRoom combatRoom)
    {
        Log($"Post-combat: RoomType={combatRoom.RoomType}, IsPreFinished={combatRoom.IsPreFinished}");
        _syncCtx.Pump();

        // Generate rewards manually instead of using TestMode auto-accept
        if (_pendingRewards == null && !_rewardsProcessed)
        {
            _goldBeforeCombat = player.Gold;
            try
            {
                bool shouldGive = combatRoom.Encounter?.ShouldGiveRewards ?? true;
                var rewardsSet = shouldGive
                    ? new RewardsSet(player).WithRewardsFromRoom(combatRoom)
                    : new RewardsSet(player).EmptyForRoom(combatRoom);
                // build 23372702: GenerateWithoutOffering() now returns Task (void);
                // generated rewards live on rewardsSet.Rewards afterwards.
                rewardsSet.GenerateWithoutOffering().GetAwaiter().GetResult();
                // Trigger BeforeCombatRewardOffered (e.g. LastingCandy increments CombatRewardsSeen here).
                if (shouldGive && _runState != null)
                {
                    try { MegaCrit.Sts2.Core.Hooks.Hook.BeforeCombatRewardOffered(rewardsSet, _runState, combatRoom).GetAwaiter().GetResult(); }
                    catch (Exception ex) { Log($"BeforeCombatRewardOffered: {ex.Message}"); }
                }
                var flatRewards = new List<Reward>();
                FlattenRewards(rewardsSet.Rewards, flatRewards);
                _syncCtx.Pump();

                // Auto-collect gold, relics, and SpecialCardRewards (e.g. ThievingHopper stolen card return,
                // LanternKey), queue interactive rewards (CardRemovalReward from ForbiddenGrimoirePower,
                // CardUpgradeReward, or remaining relics if an earlier relic yields), collect potions only
                // if a slot is open, and queue ALL CardRewards (e.g. PrayerWheel drops 2+ CardRewards!).
                var cardRewards = new List<CardReward>();
                var collected = new List<Dictionary<string, object?>>();
                var relicsBefore = player.Relics?.Select(r => r.Id.Entry).ToList() ?? new List<string>();
                var potionsBefore = player.Potions?.Where(p => p != null).Select(p => p.Id.Entry).ToList() ?? new List<string>();
                _pendingInteractiveRewards.Clear();
                bool yieldedNow = false;
                for (int riIdx = 0; riIdx < flatRewards.Count; riIdx++)
                {
                    var reward = flatRewards[riIdx];
                    if (reward is CardReward cr)
                    {
                        cardRewards.Add(cr);
                        continue;
                    }
                    if (reward is MegaCrit.Sts2.Core.Rewards.PotionReward pr)
                    {
                        try { if (!pr.IsPopulated) pr.Populate(); } catch { }
                        if (player.HasOpenPotionSlots)
                        {
                            try { pr.SelectUnsynchronized().GetAwaiter().GetResult(); _syncCtx.Pump(); }
                            catch (Exception ex) { Log($"Auto-collect potion: {ex.Message}"); }
                        }
                        else
                        {
                            _pendingPotionRewards.Add(pr);
                        }
                        continue;
                    }
                    if (reward is CardRemovalReward || reward is CardUpgradeReward)
                    {
                        _pendingInteractiveRewards.Enqueue(reward);
                        continue;
                    }
                    if (yieldedNow)
                    {
                        // A previous reward yielded for player input — defer remaining auto-collect
                        // rewards so they execute cleanly after that prompt resolves.
                        _pendingInteractiveRewards.Enqueue(reward);
                        continue;
                    }
                    if (reward is GoldReward)
                    {
                        try { reward.SelectUnsynchronized().GetAwaiter().GetResult(); _syncCtx.Pump(); }
                        catch (Exception ex) { Log($"Auto-collect gold: {ex.Message}"); }
                    }
                    else if (reward is SpecialCardReward scr)
                    {
                        var spCard = GetField(scr, "_card") as CardModel;
                        bool isStolenReturn = false;
                        try
                        {
                            var srcId = GetField(scr, "_customDescriptionEncounterSourceId");
                            isStolenReturn = srcId != null && srcId.ToString()!.Contains("THIEVING_HOPPER", StringComparison.OrdinalIgnoreCase);
                        }
                        catch { }
                        if (RunBackgroundWithSelectionYield(() => scr.SelectUnsynchronized(), "PostCombatSpecialCardReward"))
                            yieldedNow = true;
                        if (spCard != null)
                        {
                            collected.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "special_card",
                                ["name"] = _loc.Card(spCard.Id.Entry) + (spCard.IsUpgraded ? "+" : ""),
                                ["returned"] = isStolenReturn,
                            });
                        }
                    }
                    else if (reward is MegaCrit.Sts2.Core.Rewards.RelicReward)
                    {
                        if (RunBackgroundWithSelectionYield(() => reward.SelectUnsynchronized(), "PostCombatRelicReward"))
                            yieldedNow = true;
                    }
                }
                int goldDiff = player.Gold - _goldBeforeCombat;
                if (goldDiff > 0)
                    collected.Add(new Dictionary<string, object?> { ["kind"] = "gold", ["amount"] = goldDiff });
                var relicsAfter = player.Relics?.Select(r => r.Id.Entry).ToList() ?? new List<string>();
                for (int ri = relicsBefore.Count; ri < relicsAfter.Count; ri++)
                    collected.Add(new Dictionary<string, object?> { ["kind"] = "relic", ["name"] = _loc.Relic(relicsAfter[ri]) });
                var potionsAfter = player.Potions?.Where(p => p != null).Select(p => p.Id.Entry).ToList() ?? new List<string>();
                for (int pi = potionsBefore.Count; pi < potionsAfter.Count; pi++)
                    collected.Add(new Dictionary<string, object?> { ["kind"] = "potion", ["name"] = _loc.Potion(potionsAfter[pi]) });
                _lastCollectedRewards = collected.Count > 0 ? collected : null;

                _pendingCardRewardQueue.Clear();
                foreach (var cr in cardRewards) _pendingCardRewardQueue.Enqueue(cr);
                AdvancePendingCardReward();
                _pendingRewards = flatRewards;

                DrainCustomPotionRewards();
                if (yieldedNow || HasAnyPendingPrompt)
                {
                    return DetectDecisionPoint();
                }

                // Drain queued interactive rewards (e.g. ForbiddenGrimoirePower CardRemovalReward)
                if (DrainNextInteractiveReward())
                {
                    return DetectDecisionPoint();
                }

                if (_pendingCardReward != null || _pendingPotionRewards.Count > 0)
                {
                    return CardRewardState(player, combatRoom);
                }

                _pendingRewards = null;
            }
            catch (Exception ex) { Log($"Generate rewards: {ex.Message}"); }
        }

        // Drain any remaining interactive post-combat rewards (e.g. ForbiddenGrimoirePower CardRemovalReward,
        // CardUpgradeReward, or deferred RelicRewards) before finishing the combat room.
        if (_pendingInteractiveRewards.Count > 0)
        {
            if (DrainNextInteractiveReward())
                return DetectDecisionPoint();
        }

        // If additional queued card rewards or uncollected full-slot potions remain, keep presenting them
        if (_pendingCardReward != null || _pendingCardRewardQueue.Count > 0 || _pendingPotionRewards.Count > 0)
        {
            if (_pendingCardReward == null && _pendingCardRewardQueue.Count > 0)
                AdvancePendingCardReward();
            return CardRewardState(player, combatRoom);
        }

        // No more pending rewards — proceed
        _pendingCardReward = null;
        _pendingCardAlternatives.Clear();
        _pendingRewards = null;
        _rewardsProcessed = true;

        // Boss → if this Act has a SecondBoss (A10+ Act 3 Double Boss) and we just defeated
        // the first boss, return to the map so the player enters SecondBossMapPoint;
        // otherwise advance to next Act (Act 2/3 Ancient) OR Act 3 Boss → TheArchitect epilogue.
        if (combatRoom.RoomType == RoomType.Boss)
        {
            if (IsAtFirstOfDoubleBoss())
            {
                Log("First of Double Boss defeated, returning to map for second boss");
                ForceToMap();
                return MapSelectState();
            }
            return AdvanceAfterBossDefeat();
        }

        // Event combat with ShouldResumeParentEventAfterCombat=true (e.g. BattlewornDummy):
        // pop CombatRoom and call EventRoom.Resume(combatRoom) instead of skipping to map!
        if (combatRoom.ShouldResumeParentEventAfterCombat && _runState != null && _runState.CurrentRoomCount > 1)
        {
            Log("Post-combat: resuming parent event room (ShouldResumeParentEventAfterCombat=true)");
            try
            {
                RunBackgroundWithSelectionYield(
                    () => RunManager.Instance.ProceedFromTerminalRewardsScreenAsync(),
                    "ResumeParentEventAfterCombat");
                DrainCustomPotionRewards();
            }
            catch (Exception ex) { Log($"Resume parent event failed: {ex.Message}"); }
            return DetectDecisionPoint();
        }

        // Normal → go to map
        ForceToMap();
        return MapSelectState();
    }

    private bool DrainNextInteractiveReward()
    {
        while (_pendingInteractiveRewards.Count > 0)
        {
            var rw = _pendingInteractiveRewards.Dequeue();
            if (rw is GoldReward)
            {
                try { rw.SelectUnsynchronized().GetAwaiter().GetResult(); _syncCtx.Pump(); }
                catch (Exception ex) { Log($"Deferred gold: {ex.Message}"); }
                continue;
            }
            if (RunBackgroundWithSelectionYield(() => rw.SelectUnsynchronized(), $"InteractiveReward:{rw.GetType().Name}"))
                return true;
            DrainCustomPotionRewards();
        }
        return false;
    }

    private Dictionary<string, object?> CardRewardState(Player player, CombatRoom? combatRoom)
    {
        if (_pendingCardReward == null && _pendingCardRewardQueue.Count > 0)
            AdvancePendingCardReward();

        if (_pendingCardReward == null && _pendingPotionRewards.Count == 0)
            return DetectPostCombatState(player, combatRoom ?? (_runState?.CurrentRoom as CombatRoom)!);

        var cards = new List<Dictionary<string, object?>>();
        var altsExport = new List<Dictionary<string, object?>>();
        bool canSkip = true;

        if (_pendingCardReward != null)
        {
            cards = _pendingCardReward.Cards.Select((c, i) =>
            {
                var stats = new Dictionary<string, object?>();
                try { foreach (var dv in c.DynamicVars.Values) stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }
                var crkws = c.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                var crcard = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["id"] = c.Id.ToString(),
                    ["name"] = _loc.Card(c.Id.Entry),
                    ["cost"] = c.EnergyCost?.GetResolved() ?? 0,
                    ["type"] = c.Type.ToString(),
                    ["rarity"] = c.Rarity.ToString(),
                    ["upgraded"] = c.IsUpgraded,
                    ["upgrade_level"] = c.CurrentUpgradeLevel,
                    ["description"] = _loc.Bilingual("cards", c.Id.Entry + ".description"),
                    ["stats"] = stats.Count > 0 ? stats : null,
                    ["keywords"] = crkws?.Count > 0 ? crkws : null,
                    ["after_upgrade"] = GetUpgradedInfo(c),
                };
                AttachCardExtras(crcard, c, false);
                return crcard;
            }).ToList();

            try
            {
                _pendingCardAlternatives = CardRewardAlternative.Generate(_pendingCardReward)
                    .Where(a => !string.Equals(a.OptionId, "Skip", StringComparison.OrdinalIgnoreCase))
                    .ToList();
                altsExport = ExportCardRewardAlternatives(_pendingCardAlternatives);
            }
            catch { _pendingCardAlternatives.Clear(); }
            canSkip = _pendingCardReward.CanSkip;
        }

        var pendingPots = _pendingPotionRewards.Select((pr, pi) =>
        {
            var pm = pr.Potion;
            var d = pm != null ? ExportPotionPreview(pm) : new Dictionary<string, object?> { ["name"] = "药水" };
            d["index"] = pi;
            return d;
        }).ToList();

        var collectedNow = _lastCollectedRewards;
        _lastCollectedRewards = null;

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "card_reward",
            ["context"] = RunContext(),
            ["cards"] = cards,
            ["alternatives"] = altsExport.Count > 0 ? altsExport : null,
            ["pending_potions"] = pendingPots.Count > 0 ? pendingPots : null,
            ["remaining_card_rewards"] = _pendingCardRewardQueue.Count,
            ["can_skip"] = canSkip,
            ["gold_earned"] = _runState!.Players[0].Gold - _goldBeforeCombat,
            ["rewards_collected"] = collectedNow,
            ["player"] = PlayerSummary(_runState!.Players[0]),
        };
    }

    private void ForceToMap()
    {
        try
        {
            RunManager.Instance.ProceedFromTerminalRewardsScreen();
            _syncCtx.Pump();
        }
        catch { }

        if (_runState?.CurrentRoom is not MapRoom)
        {
            try { RunManager.Instance.EnterRoom(new MapRoom()).GetAwaiter().GetResult(); _syncCtx.Pump(); }
            catch (Exception ex) { Log($"ForceToMap: {ex.Message}"); }
        }
    }

    private Dictionary<string, object?> EventChoiceState(EventRoom eventRoom)
    {
        var localEvent = RunManager.Instance.EventSynchronizer?.GetLocalEvent();
        _syncCtx.Pump();

        // FakeMerchant is a Custom-layout event whose GenerateInitialOptions() is empty, so
        // EventModel marks IsFinished=true immediately; keep it open as a shop until the player
        // leaves or triggers the fight with FoulPotion!
        if (localEvent is MegaCrit.Sts2.Core.Models.Events.FakeMerchant fm && !fm.StartedFight && !_fakeMerchantLeft)
        {
            return FakeMerchantShopState(fm, _runState!.Players[0]);
        }

        // If event is finished, proceed to map
        if (localEvent == null || localEvent.IsFinished)
        {
            Log($"Event {localEvent?.GetType().Name ?? "null"} finished, proceeding");
            try
            {
                RunManager.Instance.ProceedFromTerminalRewardsScreen();
                _syncCtx.Pump();
            }
            catch { }
            // Force to map if still in event room
            if (_runState?.CurrentRoom is EventRoom)
            {
                try { RunManager.Instance.EnterRoom(new MapRoom()).GetAwaiter().GetResult(); _syncCtx.Pump(); }
                catch { }
            }
            return _runState?.CurrentRoom is MapRoom ? MapSelectState() : DetectDecisionPoint();
        }

        var currentOptions = localEvent.CurrentOptions;
        if (currentOptions == null || currentOptions.Count == 0)
        {
            Log($"Event {localEvent.GetType().Name} has no options, auto-skipping");
            try { RunManager.Instance.EnterRoom(new MapRoom()).GetAwaiter().GetResult(); _syncCtx.Pump(); }
            catch { }
            return MapSelectState();
        }

        var options = currentOptions
            .Select((opt, i) =>
            {
                // Try to resolve title via loc tables
                string? title = null;
                if (opt.Title != null)
                {
                    var t = _loc.Bilingual(opt.Title.LocTable, opt.Title.LocEntryKey);
                    // Check if we actually found a translation (not just the key echoed back)
                    if (t != opt.Title.LocEntryKey)
                        title = t;
                }
                // Fallback: try to extract option ID from the key and look up as relic/card/potion
                if (title == null && opt.TextKey != null)
                {
                    // TextKey like "NEOW.pages.INITIAL.options.STONE_HUMIDIFIER" → extract "STONE_HUMIDIFIER"
                    var parts = opt.TextKey.Split('.');
                    var optionId = parts.Length > 0 ? parts[^1] : opt.TextKey;
                    // Try relic, then card, then just use the optionId
                    var relic = _loc.Relic(optionId);
                    if (relic != optionId + ".title")
                        title = relic;
                    else
                    {
                        var card = _loc.Card(optionId);
                        if (card != optionId + ".title")
                            title = card;
                        else
                            title = optionId.Replace("_", " ");
                    }
                }
                title ??= $"option_{i}";

                // Description: try loc table first
                string? optDesc = null;
                if (opt.Description != null && !string.IsNullOrEmpty(opt.Description.LocEntryKey))
                {
                    var d = _loc.Bilingual(opt.Description.LocTable, opt.Description.LocEntryKey);
                    if (d != opt.Description.LocEntryKey)
                        optDesc = d;
                }
                // Fallback: try relic/card description
                if (optDesc == null && opt.TextKey != null)
                {
                    var parts = opt.TextKey.Split('.');
                    var optionId = parts.Length > 0 ? parts[^1] : opt.TextKey;
                    var rd = _loc.Bilingual("relics", optionId + ".description");
                    if (rd != optionId + ".description")
                        optDesc = rd;
                }

                // Extract vars: event DynamicVars + option Title/Description Variables + relic DynamicVars
                Dictionary<string, object?>? optVars = null;
                try
                {
                    // Event's DynamicVars (covers Gold, HpLoss, Heal, StringVars like Relic/Curse/Enchantment, etc.)
                    if (localEvent.DynamicVars?.Values != null)
                    {
                        optVars = new Dictionary<string, object?>();
                        foreach (var dv in localEvent.DynamicVars.Values)
                            optVars[dv.Name] = ExportDynamicVarValue(dv);
                    }
                }
                catch { }
                try
                {
                    if (opt.Title?.Variables != null && opt.Title.Variables.Count > 0)
                    {
                        optVars ??= new Dictionary<string, object?>();
                        MergeLocVars(optVars, opt.Title.Variables);
                    }
                    if (opt.Description?.Variables != null && opt.Description.Variables.Count > 0)
                    {
                        optVars ??= new Dictionary<string, object?>();
                        MergeLocVars(optVars, opt.Description.Variables);
                    }
                }
                catch { }
                // Also try attached opt.Relic vars or Neow relic vars
                if (opt.Relic != null)
                {
                    try
                    {
                        optVars ??= new Dictionary<string, object?>();
                        foreach (var dv in opt.Relic.DynamicVars.Values)
                            optVars[dv.Name] = ExportDynamicVarValue(dv);
                    }
                    catch { }
                }
                else if (opt.TextKey != null)
                {
                    try
                    {
                        var parts = opt.TextKey.Split('.');
                        var optionId = parts.Length > 0 ? parts[^1] : opt.TextKey;
                        var relicModel = ModelDb.GetById<RelicModel>(new ModelId("RELIC", optionId));
                        if (relicModel != null)
                        {
                            optVars ??= new Dictionary<string, object?>();
                            var mutable = relicModel.ToMutable();
                            foreach (var dv in mutable.DynamicVars.Values)
                                optVars[dv.Name] = ExportDynamicVarValue(dv);
                        }
                    }
                    catch { }
                }

                // `RandomCard` (Slippery Bridge / Overcome) carries a *deck index*, but the
                // description template `{RandomCard}` should render that deck card's name. Resolve
                // it to the localized name so clients can substitute it (#58). Scoped to this var
                // name on purpose: other card vars (e.g. Wood Carvings' BirdCard/ToricCard) index
                // a transform-target pool, not the deck, so a generic rule would mis-resolve them.
                if (optVars != null && optVars.TryGetValue("RandomCard", out var rcVal) && rcVal is int rcIdx)
                {
                    try
                    {
                        var deck = _runState?.Players?[0]?.Deck?.Cards;
                        if (deck != null && rcIdx >= 0 && rcIdx < deck.Count && deck[rcIdx] != null)
                            optVars["RandomCard"] = _loc.Card(deck[rcIdx].Id.Entry);
                    }
                    catch { }
                }

                return new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["title"] = title,
                    ["description"] = optDesc,
                    ["text_key"] = opt.TextKey,
                    ["is_locked"] = opt.IsLocked,
                    ["vars"] = optVars?.Count > 0 ? optVars : null,
                };
            }).ToList();

        // Resolve event name — try ancients table first (for Neow), then events
        var eventEntry = localEvent.Id?.Entry ?? localEvent.GetType().Name.ToUpperInvariant();
        var eventName = _loc.Bilingual("ancients", eventEntry + ".title");
        if (eventName == eventEntry + ".title")
            eventName = _loc.Event(eventEntry);

        // Resolve event description, suppress if key not found
        string? eventDesc = null;
        if (localEvent.Description != null)
        {
            var d = _loc.Bilingual(localEvent.Description.LocTable, localEvent.Description.LocEntryKey);
            if (d != localEvent.Description.LocEntryKey)
                eventDesc = d;
        }

        // Collect top-level event_vars for rendering event narrative description
        Dictionary<string, object?>? eventVars = null;
        try
        {
            eventVars = new Dictionary<string, object?>();
            if (localEvent.DynamicVars?.Values != null)
                foreach (var dv in localEvent.DynamicVars.Values)
                    eventVars[dv.Name] = ExportDynamicVarValue(dv);
            if (localEvent.Description?.Variables != null)
                MergeLocVars(eventVars, localEvent.Description.Variables);
        }
        catch { }

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "event_choice",
            ["context"] = RunContext(),
            ["event_name"] = eventName,
            ["description"] = eventDesc,
            ["event_vars"] = eventVars?.Count > 0 ? eventVars : null,
            ["options"] = options,
            ["player"] = PlayerSummary(_runState!.Players[0]),
        };
    }

    private Dictionary<string, object?> RestSiteState(RestSiteRoom restRoom)
    {
        var options = restRoom.Options;
        var player = _runState!.Players[0];

        if (options == null || options.Count == 0)
        {
            // Options empty = choice already made (synchronizer cleared them), go to map
            Log("Rest site: options empty, proceeding to map");
            ForceToMap();
            return MapSelectState();
        }

        var optionList = options.Select((opt, i) =>
        {
            string title = opt.OptionId;
            try
            {
                var t = _loc.Bilingual(opt.Title.LocTable, opt.Title.LocEntryKey);
                if (!string.IsNullOrEmpty(t) && t != opt.Title.LocEntryKey) title = t;
            }
            catch { }

            string? desc = null;
            var vars = new Dictionary<string, object?>();
            try
            {
                var locDesc = opt.Description;
                if (locDesc != null)
                {
                    var d = _loc.Bilingual(locDesc.LocTable, locDesc.LocEntryKey);
                    if (!string.IsNullOrEmpty(d) && d != locDesc.LocEntryKey) desc = d;
                    if (locDesc.Variables != null)
                        MergeLocVars(vars, locDesc.Variables);
                }
            }
            catch { }

            return new Dictionary<string, object?>
            {
                ["index"] = i,
                ["option_id"] = opt.OptionId,
                ["title"] = title,
                ["name"] = title,
                ["description"] = desc,
                ["vars"] = vars.Count > 0 ? vars : null,
                ["is_enabled"] = opt.IsEnabled,
                ["is_locked"] = !opt.IsEnabled,
            };
        }).ToList();

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "rest_site",
            ["context"] = RunContext(),
            ["options"] = optionList,
            ["can_leave"] = true,
            ["player"] = PlayerSummary(player),
        };
    }

    private Dictionary<string, object?> ShopState(MerchantRoom merchantRoom, Player player)
    {
        var inv = RunManager.Instance.MerchantSynchronizer.GetLocalInventory();
        if (inv == null) { ForceToMap(); return MapSelectState(); }

        var cards = inv.CharacterCardEntries.Concat(inv.ColorlessCardEntries)
            .Select((e, i) =>
            {
                var card = e.CreationResult?.Card;
                var entry = card?.Id.Entry ?? "?";
                var stats = new Dictionary<string, object?>();
                int cardCost = 0;
                try
                {
                    if (card != null)
                    {
                        cardCost = card.EnergyCost?.GetResolved() ?? 0;
                        // The shop entry's card can have uninitialized DynamicVars (stats: null
                        // while after_upgrade is populated, #68). Read base stats from a fresh
                        // ModelDb clone at the card's current upgrade level, like GetUpgradedInfo.
                        var fresh = ModelDb.GetById<CardModel>(card.Id).ToMutable();
                        for (int u = 0; u < card.CurrentUpgradeLevel; u++)
                        {
                            fresh.UpgradeInternal();
                            fresh.FinalizeUpgradeInternal();
                        }
                        foreach (var dv in fresh.DynamicVars.Values)
                            stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv);
                    }
                }
                catch { }
                var shopkws = card?.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                var shcard = new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = card != null ? _loc.Card(entry) : "已售出",
                    ["type"] = card?.Type.ToString() ?? "?",
                    ["rarity"] = card?.Rarity.ToString() ?? "?",
                    ["upgraded"] = card?.IsUpgraded ?? false,
                    ["upgrade_level"] = card?.CurrentUpgradeLevel ?? 0,
                    ["card_cost"] = cardCost,
                    ["description"] = card != null ? _loc.Bilingual("cards", entry + ".description") : "",
                    ["stats"] = stats.Count > 0 ? stats : null,
                    ["keywords"] = shopkws?.Count > 0 ? shopkws : null,
                    ["after_upgrade"] = card != null ? GetUpgradedInfo(card) : null,
                    ["cost"] = e.Cost,
                    ["is_stocked"] = e.IsStocked,
                    ["on_sale"] = e.IsOnSale,
                };
                if (card != null) AttachCardExtras(shcard, card, false);
                return shcard;
            }).ToList();

        var relics = inv.RelicEntries.Select((e, i) =>
        {
            var rVars = new Dictionary<string, object?>();
            try { if (e.Model != null) foreach (var dv in e.Model.DynamicVars.Values) rVars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
            return new Dictionary<string, object?>
            {
                ["index"] = i,
                ["name"] = e.Model != null ? _loc.Relic(e.Model.Id.Entry) : "已售出",
                ["description"] = e.Model != null ? _loc.Bilingual("relics", e.Model.Id.Entry + ".description") : "",
                ["vars"] = rVars.Count > 0 ? rVars : null,
                ["cost"] = e.Cost,
                ["is_stocked"] = e.IsStocked,
            };
        }).ToList();

        var potions = inv.PotionEntries.Select((e, i) =>
        {
            var pVars = new Dictionary<string, object?>();
            try { if (e.Model != null) foreach (var dv in e.Model.DynamicVars.Values) pVars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
            return new Dictionary<string, object?>
            {
                ["index"] = i,
                ["name"] = e.Model != null ? _loc.Potion(e.Model.Id.Entry) : "已售出",
                ["description"] = e.Model != null ? _loc.Bilingual("potions", e.Model.Id.Entry + ".description") : "",
                ["vars"] = pVars.Count > 0 ? pVars : null,
                ["cost"] = e.Cost,
                ["is_stocked"] = e.IsStocked,
            };
        }).ToList();

        var removal = inv.CardRemovalEntry;
        bool hasFoulPotion = player.Potions?.Any(p => p is MegaCrit.Sts2.Core.Models.Potions.FoulPotion) ?? false;

        var blitzEntries = (inv.BlitzEntries ?? (IReadOnlyList<MegaCrit.Sts2.Core.Entities.Merchant.BlitzMerchantEntry>)Array.Empty<MegaCrit.Sts2.Core.Entities.Merchant.BlitzMerchantEntry>())
            .Select((e, i) =>
            {
                string title = e.MerchantEntryType.ToString();
                string desc = "";
                try
                {
                    var t = _loc.Bilingual(e.Title.LocTable, e.Title.LocEntryKey);
                    if (!string.IsNullOrEmpty(t) && t != e.Title.LocEntryKey) title = t;
                    if (e.Title.Variables != null)
                    {
                        foreach (var kv in e.Title.Variables)
                        {
                            string? val = null;
                            if (kv.Value is LocString ls)
                            {
                                var tr = _loc.Bilingual(ls.LocTable, ls.LocEntryKey);
                                val = (!string.IsNullOrEmpty(tr) && tr != ls.LocEntryKey) ? tr : ls.GetFormattedText();
                            }
                            else if (kv.Value != null) val = kv.Value.ToString();
                            if (!string.IsNullOrEmpty(val))
                                title = title.Replace("{" + kv.Key + "}", val);
                        }
                    }
                }
                catch { }
                try
                {
                    var d = _loc.Bilingual(e.Description.LocTable, e.Description.LocEntryKey);
                    if (!string.IsNullOrEmpty(d) && d != e.Description.LocEntryKey) desc = d;
                }
                catch { }
                return new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["type"] = e.MerchantEntryType.ToString(),
                    ["title"] = title,
                    ["description"] = desc,
                    ["cost"] = e.Cost,
                    ["is_stocked"] = e.IsStocked,
                    ["is_cursed"] = e.IsCursed,
                    ["is_rare"] = e.IsRare,
                };
            }).ToList();

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "shop",
            ["context"] = RunContext(),
            ["cards"] = cards,
            ["relics"] = relics,
            ["potions"] = potions,
            ["blitz_entries"] = blitzEntries.Count > 0 ? blitzEntries : null,
            ["is_blitz_shop"] = blitzEntries.Count > 0,
            ["card_removal_cost"] = removal?.Cost,
            ["card_removal_available"] = removal?.IsStocked ?? false,
            ["can_throw_foul_potion"] = hasFoulPotion,
            ["player"] = PlayerSummary(player),
        };
    }

    private Dictionary<string, object?> FakeMerchantShopState(MegaCrit.Sts2.Core.Models.Events.FakeMerchant fm, Player player)
    {
        var inv = fm.Inventory;
        var relics = (inv?.RelicEntries ?? (IReadOnlyList<MegaCrit.Sts2.Core.Entities.Merchant.MerchantRelicEntry>)Array.Empty<MegaCrit.Sts2.Core.Entities.Merchant.MerchantRelicEntry>())
            .Select((e, i) =>
            {
                var rVars = new Dictionary<string, object?>();
                try { if (e.Model != null) foreach (var dv in e.Model.DynamicVars.Values) rVars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
                return new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = e.Model != null ? _loc.Relic(e.Model.Id.Entry) : "已售出",
                    ["description"] = e.Model != null ? _loc.Bilingual("relics", e.Model.Id.Entry + ".description") : "",
                    ["vars"] = rVars.Count > 0 ? rVars : null,
                    ["cost"] = e.Cost,
                    ["is_stocked"] = e.IsStocked,
                };
            }).ToList();

        bool hasFoulPotion = player.Potions?.Any(p => p is MegaCrit.Sts2.Core.Models.Potions.FoulPotion) ?? false;
        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "shop",
            ["is_fake_merchant"] = true,
            ["shop_title"] = _loc.Event("FAKE_MERCHANT"),
            ["context"] = RunContext(),
            ["cards"] = new List<Dictionary<string, object?>>(),
            ["relics"] = relics,
            ["potions"] = new List<Dictionary<string, object?>>(),
            ["card_removal_cost"] = null,
            ["card_removal_available"] = false,
            ["can_throw_foul_potion"] = hasFoulPotion,
            ["player"] = PlayerSummary(player),
        };
    }

    private static object? GetField(object obj, string name)
    {
        var t = obj.GetType();
        while (t != null)
        {
            var f = t.GetField(name, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public);
            if (f != null) return f.GetValue(obj);
            t = t.BaseType;
        }
        return null;
    }

    private Dictionary<string, object?> CrystalSphereState(Player player, MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame cs)
    {
        int w = cs.cells.GetLength(0);
        int h = cs.cells.GetLength(1);
        var revealedItems = (GetField(cs, "_revealed") as System.Collections.IEnumerable)?
            .Cast<MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereItem>()
            .ToHashSet() ?? new HashSet<MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereItem>();

        string ClassifyItem(MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereItem? it)
        {
            if (it == null) return "empty";
            var tn = it.GetType().Name;
            if (tn.Contains("Relic")) return "relic";
            if (tn.Contains("Potion")) return "potion";
            if (tn.Contains("Card")) return "card";
            if (tn.Contains("Curse")) return "curse";
            if (tn.Contains("Gold")) return "gold";
            return "item";
        }

        var rows = new List<List<Dictionary<string, object?>>>();
        for (int y = 0; y < h; y++)
        {
            var row = new List<Dictionary<string, object?>>();
            for (int x = 0; x < w; x++)
            {
                var cell = cs.cells[x, y];
                string kind = cell.IsHidden ? "hidden" : ClassifyItem(cell.Item);
                row.Add(new Dictionary<string, object?>
                {
                    ["x"] = x,
                    ["y"] = y,
                    ["hidden"] = cell.IsHidden,
                    ["kind"] = kind,
                    ["revealed"] = cell.Item != null && revealedItems.Contains(cell.Item),
                });
            }
            rows.Add(row);
        }

        var revealedList = revealedItems.Select(it => new Dictionary<string, object?>
        {
            ["kind"] = ClassifyItem(it),
            ["name"] = it.GetType().Name.Replace("CrystalSphere", ""),
        }).ToList();

        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "crystal_sphere",
            ["context"] = RunContext(),
            ["width"] = w,
            ["height"] = h,
            ["divination_count"] = cs.DivinationCount,
            ["tool"] = cs.CrystalSphereTool == MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame.CrystalSphereToolType.Small ? "small" : "big",
            ["rows"] = rows,
            ["revealed_items"] = revealedList,
            ["player"] = PlayerSummary(player),
        };
    }

    private Dictionary<string, object?> TreasureState(TreasureRoom treasureRoom)
    {
        // Treasure rooms give relics via TreasureRoomRelicSynchronizer
        Log("Treasure room — collecting rewards");

        WaitForActionExecutor();
        _syncCtx.Pump();

        // TreasureRoom.EnterInternal opens a relic-picking session (BeginRelicPicking) that the
        // headless must drive, otherwise (a) no relic is ever awarded and (b) the session stays
        // open so the NEXT treasure room's BeginRelicPicking throws "relic picking session while
        // one was already occurring!" (issue #56). Auto-pick the first offered relic: PickRelicLocally
        // enqueues a PickRelicAction whose execution awards the relic and ends the session
        // (OnPicked -> EndRelicVoting). An empty offer is closed with CompleteWithNoRelics.
        var treasurePlayer = _runState?.Players?[0];
        int goldBeforeTreasure = treasurePlayer?.Gold ?? 0;
        var treasureLoot = new List<Dictionary<string, object?>>();
        bool treasureYielded = false;

        try
        {
            var relicSync = RunManager.Instance.TreasureRoomRelicSynchronizer;
            if (relicSync?.CurrentRelics != null)
            {
                List<MegaCrit.Sts2.Core.Entities.TreasureRelicPicking.RelicPickingResult>? awarded = null;
                Action<List<MegaCrit.Sts2.Core.Entities.TreasureRelicPicking.RelicPickingResult>, bool> capture = (r, _x) => awarded = r;
                relicSync.RelicsAwarded += capture;
                try
                {
                    if (relicSync.CurrentRelics.Count > 0)
                    {
                        Log($"Auto-picking treasure relic 0 of {relicSync.CurrentRelics.Count}");
                        relicSync.PickRelicLocally(0);
                    }
                    else
                    {
                        relicSync.CompleteWithNoRelics();
                    }
                    _syncCtx.Pump();
                    WaitForActionExecutor();
                    _syncCtx.Pump();
                }
                finally { relicSync.RelicsAwarded -= capture; }

                if (awarded != null)
                {
                    foreach (var res in awarded)
                    {
                        if (res.relic != null && res.player != null)
                        {
                            var rName = _loc.Relic(res.relic.Id.Entry);
                            treasureLoot.Add(new Dictionary<string, object?>
                            {
                                ["kind"] = "relic",
                                ["id"] = res.relic.Id.Entry,
                                ["name"] = rName,
                                ["description"] = _loc.Bilingual("relics", res.relic.Id.Entry + ".description"),
                            });
                            if (RunBackgroundWithSelectionYield(() => RelicCmd.Obtain(res.relic.ToMutable(), res.player), $"TreasureRelic:{res.relic.Id.Entry}"))
                                treasureYielded = true;
                        }
                    }
                }
            }
        }
        catch (Exception ex) { Log($"Treasure relic pick: {ex.Message}"); }

        if (!treasureYielded)
        {
            try
            {
                treasureRoom.DoNormalRewards().GetAwaiter().GetResult();
                _syncCtx.Pump();
                treasureRoom.DoExtraRewardsIfNeeded().GetAwaiter().GetResult();
                _syncCtx.Pump();
            }
            catch (InvalidOperationException ex) when (ex.Message.Contains("relic picking session"))
            {
                Log($"Relic session conflict, waiting and retrying: {ex.Message}");
                WaitForActionExecutor();
                _syncCtx.Pump();
                try
                {
                    treasureRoom.DoNormalRewards().GetAwaiter().GetResult();
                    _syncCtx.Pump();
                    treasureRoom.DoExtraRewardsIfNeeded().GetAwaiter().GetResult();
                    _syncCtx.Pump();
                }
                catch (Exception retryEx) { Log($"Treasure rewards retry failed: {retryEx.Message}"); }
            }
            catch (Exception ex) { Log($"Treasure rewards: {ex.Message}"); }
        }

        int treasureGold = (treasurePlayer?.Gold ?? goldBeforeTreasure) - goldBeforeTreasure;
        if (treasureGold > 0)
            treasureLoot.Add(new Dictionary<string, object?> { ["kind"] = "gold", ["amount"] = treasureGold });
        _lastTreasureLoot = treasureLoot.Count > 0 ? treasureLoot : null;

        if (treasureYielded || _cardSelector.HasPending || _cardSelector.HasPendingReward || _pendingBundles != null)
            return DetectDecisionPoint();

        ForceToMap();
        return MapSelectState();
    }

    private Dictionary<string, object?> GameOverState(bool isVictory)
    {
        var player = _runState!.Players[0];
        var summary = PlayerSummary(player);
        // BUG-005: When player died, the engine resets HP to max. Use last known HP instead.
        if (!isVictory)
            summary["hp"] = _lastKnownHp > 0 ? 0 : (player.Creature?.CurrentHp ?? 0);
        return new Dictionary<string, object?>
        {
            ["type"] = "decision",
            ["decision"] = "game_over",
            ["context"] = RunContext(),
            ["victory"] = isVictory,
            ["player"] = summary,
            ["act"] = _runState.CurrentActIndex + 1,
            ["floor"] = _runState.ActFloor,
        };
    }

    #endregion

    #region Helpers

    private bool HasPendingSelection => _cardSelector.HasPending || _cardSelector.HasPendingReward ||
        (_pendingBundles != null && _pendingBundleTcs != null && !_pendingBundleTcs.Task.IsCompleted);

    private Dictionary<string, object?> CombatTurnTimeoutState(Player player)
    {
        var combat = CombatManager.Instance.DebugOnlyGetState();
        var response = Error("Combat turn timed out before reaching the next decision. " +
            "The run has not been marked as a defeat; see stderr for engine diagnostics.");
        response["error_code"] = "combat_turn_timeout";
        response["context"] = RunContext();
        response["player"] = PlayerSummary(player);
        response["round"] = combat?.RoundNumber;
        response["player_phase"] = player.PlayerCombatState?.Phase.ToString();
        response["combat_in_progress"] = CombatManager.Instance.IsInProgress;
        response["action_executor_running"] = RunManager.Instance.ActionExecutor.IsRunning;
        Log($"Combat turn timeout: hp={player.Creature.CurrentHp}, round={combat?.RoundNumber}, " +
            $"phase={player.PlayerCombatState?.Phase}, in_progress={CombatManager.Instance.IsInProgress}");
        return response;
    }

    private void WaitForEventOption()
    {
        var task = _pendingEventOptionTask;
        if (task == null) return;

        var deadline = Environment.TickCount64 + 3000;
        while (!task.IsCompleted)
        {
            _syncCtx.Pump();
            if (task.IsCompleted) break;
            if (_cardSelector.HasPending || _cardSelector.HasPendingReward ||
                (_pendingBundles != null && _pendingBundleTcs != null && !_pendingBundleTcs.Task.IsCompleted) ||
                (ActiveCrystalSphere != null && !ActiveCrystalSphere.IsFinished))
                return;
            if (Environment.TickCount64 >= deadline)
                throw new TimeoutException("Event option did not finish or reach a selection within 3 seconds");
            Thread.Sleep(1);
        }

        _pendingEventOptionTask = null;
        // Surface failed continuations instead of silently re-exporting old options.
        task.GetAwaiter().GetResult();
        _syncCtx.Pump();
    }

    private void WaitForActionExecutor()
    {
        try
        {
            // Ensure sync context is set for this thread
            SynchronizationContext.SetSynchronizationContext(_syncCtx);

            // Pump the synchronization context to execute any pending continuations
            _syncCtx.Pump();

            // Executor may stay "running" while the game awaits headless card selection / reward (e.g. Attack Potion).
            // Spinning here would time out and downstream code could mis-handle an in-flight potion use (BUG-026).
            if (_cardSelector.HasPending || _cardSelector.HasPendingReward)
                return;

            var executor = RunManager.Instance.ActionExecutor;
            if (executor.IsRunning)
            {
                // Pump while waiting for executor
                int maxPumps = 1000;
                for (int i = 0; i < maxPumps; i++)
                {
                    _syncCtx.Pump();
                    if (!executor.IsRunning) break;
                    Thread.Sleep(1);
                }
            }
        }
        catch (Exception ex)
        {
            Log($"WaitForActionExecutor exception: {ex.Message}");
        }
    }

    private void SpinWaitForCombatStable()
    {
        int maxIterations = 200;
        for (int i = 0; i < maxIterations; i++)
        {
            _syncCtx.Pump();
            if (!CombatManager.Instance.IsInProgress) return;
            if (IsPlayPhase()) return;
            WaitForActionExecutor();
            if (IsPlayPhase() || !CombatManager.Instance.IsInProgress) return;
            Thread.Sleep(5);
        }
    }

    /// <summary>Compute what a card would look like after upgrading (stats + cost + description).</summary>
    private Dictionary<string, object?>? GetUpgradedInfo(CardModel card)
    {
        if (!card.IsUpgradable) return null;
        try
        {
            var clone = ModelDb.GetById<CardModel>(card.Id).ToMutable();
            // Apply existing upgrades first
            for (int i = 0; i < card.CurrentUpgradeLevel; i++)
            {
                clone.UpgradeInternal();
                clone.FinalizeUpgradeInternal();
            }
            // Apply one more upgrade
            clone.UpgradeInternal();
            clone.FinalizeUpgradeInternal();

            var stats = new Dictionary<string, object?>();
            try { foreach (var dv in clone.DynamicVars.Values) stats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }

            // Compare keywords before/after upgrade
            var oldKws = card.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToHashSet() ?? new();
            var newKws = clone.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToHashSet() ?? new();
            var addedKws = newKws.Except(oldKws).ToList();
            var removedKws = oldKws.Except(newKws).ToList();

            return new Dictionary<string, object?>
            {
                ["cost"] = clone.EnergyCost?.GetResolved() ?? 0,
                ["stats"] = stats.Count > 0 ? stats : null,
                ["description"] = _loc.Bilingual("cards", card.Id.Entry + ".description"),
                ["added_keywords"] = addedKws.Count > 0 ? addedKws : null,
                ["removed_keywords"] = removedKws.Count > 0 ? removedKws : null,
            };
        }
        catch { return null; }
    }

    private Dictionary<string, object?> PlayerSummary(Player player)
    {
        return new Dictionary<string, object?>
        {
            ["name"] = _loc.Bilingual("characters", (player.Character?.Id.Entry ?? "IRONCLAD") + ".title"),
            ["hp"] = player.Creature?.CurrentHp ?? 0,
            ["max_hp"] = player.Creature?.MaxHp ?? 0,
            ["block"] = player.Creature?.Block ?? 0,
            ["gold"] = player.Gold,
            ["relics"] = player.Relics?.Select(r =>
            {
                var vars = new Dictionary<string, object?>();
                try { foreach (var dv in r.DynamicVars.Values) vars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
                bool showCounter = false;
                int? counter = null;
                try
                {
                    showCounter = r.ShowCounter;
                    if (showCounter) counter = r.DisplayAmount;
                }
                catch { }
                return new Dictionary<string, object?>
                {
                    ["id"] = r.Id.Entry,
                    ["name"] = _loc.Relic(r.Id.Entry),
                    ["description"] = _loc.Bilingual("relics", r.Id.Entry + ".description"),
                    ["vars"] = vars.Count > 0 ? vars : null,
                    ["show_counter"] = showCounter,
                    ["counter"] = counter,
                    ["status"] = r.Status.ToString(),
                    ["used_up"] = r.IsUsedUp,
                };
            }).ToList(),
            ["max_potion_slots"] = player.MaxPotionCount,
            ["potions"] = player.Potions?.Select((p, i) =>
            {
                if (p == null) return null;
                var pvars = new Dictionary<string, object?>();
                try { foreach (var dv in p.DynamicVars.Values) pvars[dv.Name] = ExportDynamicVarValue(dv); } catch { }
                return new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = _loc.Potion(p.Id.Entry),
                    ["description"] = _loc.Bilingual("potions", p.Id.Entry + ".description"),
                    ["vars"] = pvars.Count > 0 ? pvars : null,
                    ["target_type"] = p.TargetType.ToString(),
                    ["usage"] = p.Usage.ToString(),
                };
            }).Where(x => x != null).ToList(),
            ["deck_size"] = player.Deck?.Cards?.Count(c => c != null) ?? 0,
            ["deck"] = player.Deck?.Cards?.Where(c => c != null).Select(c =>
            {
                var dstats = new Dictionary<string, object?>();
                try { foreach (var dv in c.DynamicVars.Values) dstats[dv.Name.ToLowerInvariant()] = ExportDynamicVarValue(dv); } catch { }
                var dkws = c.Keywords?.Where(k => k != CardKeyword.None).Select(k => k.ToString()).ToList();
                var dcard = new Dictionary<string, object?>
                {
                    ["id"] = c.Id.ToString(),
                    ["name"] = _loc.Card(c.Id.Entry),
                    ["cost"] = c.EnergyCost?.GetResolved() ?? 0,
                    ["type"] = c.Type.ToString(),
                    ["rarity"] = c.Rarity.ToString(),
                    ["upgraded"] = c.IsUpgraded,
                    ["upgrade_level"] = c.CurrentUpgradeLevel,
                    ["description"] = _loc.Bilingual("cards", c.Id.Entry + ".description"),
                    ["stats"] = dstats.Count > 0 ? dstats : null,
                    ["keywords"] = dkws?.Count > 0 ? dkws : null,
                    ["after_upgrade"] = GetUpgradedInfo(c),
                };
                AttachCardExtras(dcard, c, false);
                return dcard;
            }).ToList(),
        };
    }

    /// <summary>Common context added to every decision point.</summary>
    private Dictionary<string, object?> RunContext()
    {
        if (_runState == null) return new();
        var ctx = new Dictionary<string, object?>
        {
            ["act"] = _runState.CurrentActIndex + 1,
            ["act_name"] = _loc.Act(_runState.Act?.Id.Entry ?? "OVERGROWTH"),
            ["floor"] = _runState.ActFloor,
            ["room_type"] = _runState.CurrentRoom?.RoomType.ToString(),
            ["game_mode"] = _runState.GameMode.ToString(),
            ["is_custom"] = _runState.IsCustomGame,
            ["ascension"] = _runState.AscensionLevel,
        };

        // Boss encounter info — use BossEncounter / SecondBossEncounter from Act (only present when Act has Double Boss)
        try
        {
            var bossIdEntry = _runState.Act?.BossEncounter?.Id?.Entry;
            if (!string.IsNullOrEmpty(bossIdEntry))
            {
                ctx["boss"] = new Dictionary<string, object?>
                {
                    ["id"] = bossIdEntry,
                    ["name"] = ResolveBossTitle(bossIdEntry),
                };
            }
            var secondBossIdEntry = (_runState.Act?.HasSecondBoss == true)
                ? _runState.Act.SecondBossEncounter?.Id?.Entry
                : null;
            if (!string.IsNullOrEmpty(secondBossIdEntry))
            {
                ctx["second_boss"] = new Dictionary<string, object?>
                {
                    ["id"] = secondBossIdEntry,
                    ["name"] = ResolveBossTitle(secondBossIdEntry),
                };
            }
        }
        catch { }

        return ctx;
    }

    private static void EnsureModelDbInitialized()
    {
        if (_modelDbInitialized) return;
        _modelDbInitialized = true;

        TestMode.IsOn = true;

        // The current engine requires mod discovery and assembly metadata even
        // for unmodded runs. TestMode skips filesystem/workshop mod loading.
        MegaCrit.Sts2.Core.Modding.ModManager.Initialize(
            new MegaCrit.Sts2.Core.Modding.ModManagerFileIo(), null, null).GetAwaiter().GetResult();
        MegaCrit.Sts2.Core.Modding.AssemblyInfo.Init();

        // Install inline sync context on main thread
        SynchronizationContext.SetSynchronizationContext(_syncCtx);

        // Initialize PlatformServices before anything touches PlatformUtil
        try
        {
            // Try to access PlatformUtil to trigger its static init
            // If it fails, it won't be available but most code checks SteamInitializer.Initialized
            var _ = MegaCrit.Sts2.Core.Platform.PlatformUtil.PrimaryPlatform;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] PlatformUtil init: {ex.Message}");
        }

        // Initialize SaveManager with a dummy profile for save/load support
        try { SaveManager.Instance.InitProfileId(0); }
        catch (Exception ex) { Console.Error.WriteLine($"[WARN] SaveManager.InitProfileId: {ex.Message}"); }

        // Initialize PrefsSave (FastMode etc.). build 23372702 reads PrefsSave.FastMode
        // from many gameplay paths (e.g. Slice.OnPlay anim delay); without this the
        // PrefsSave getter returns null and those paths NRE.
        try { SaveManager.Instance.InitPrefsDataForTest(); }
        catch (Exception ex) { Console.Error.WriteLine($"[WARN] SaveManager.InitPrefsDataForTest: {ex.Message}"); }

        // Install the Task.Yield patch but keep SuppressYield=false by default.
        // SuppressYield is toggled to true only during EndTurn to prevent boss fight deadlocks.
        PatchTaskYield();

        // Patch Cmd.Wait to be a no-op in headless mode.
        // Cmd.Wait(duration) is used for UI animations (e.g., PreviewCardPileAdd during
        // Vantom's Dismember move adding Wounds). In headless mode, these never complete
        // because there's no Godot scene tree, causing the ActionExecutor to deadlock.
        PatchCmdWait();

        // Patch TalkCmd.Play to a no-op (issue #64). Monster speech-bubble VFX during
        // moves (e.g. BygoneEffigy.WakeMove) NRE in headless and break the enemy turn.
        PatchTalkCmd();

        // Patch TestMode.IsOn gameplay divergences (CallingBell / Cauldron hardcoded test drops)
        // and capture Godot-only minigame screens (CrystalSphere) for headless interaction.
        PatchHeadlessDivergences();

        // Initialize localization system (needed for events, cards, etc.)
        InitLocManager();

        var subtypes = MegaCrit.Sts2.Core.Models.AbstractModelSubtypes.All;
        int registered = 0, failed = 0;
        for (int i = 0; i < subtypes.Count; i++)
        {
            try
            {
                ModelDb.Inject(subtypes[i]);
                registered++;
            }
            catch (Exception ex)
            {
                failed++;
                // Only log first few failures to reduce noise
                if (failed <= 5)
                    Console.Error.WriteLine($"[WARN] Failed to register {subtypes[i].Name}: {ex.GetType().Name}: {ex.Message}");
            }
        }
        Console.Error.WriteLine($"[INFO] ModelDb: {registered} registered, {failed} failed out of {subtypes.Count}");

        // Progress now resolves character models, so register ModelDb first.
        SaveManager.Instance.InitProgressData();

        // The built-in test reward selector assumes every reward is taken.
        // Mirror leaving the reward screen after our explicit take/skip prompts
        // so skipped cards finish the set and its event continuation can resume.
        RewardsSet.testSelector = async set =>
        {
            var synchronizer = RunManager.Instance.RewardsSetSynchronizer;
            foreach (var reward in set.Rewards)
            {
                if (reward is PotionReward pr && !set.Player.HasOpenPotionSlots)
                {
                    try { if (!pr.IsPopulated) pr.Populate(); } catch { }
                    lock (_pendingCustomPotionRewards) { _pendingCustomPotionRewards.Add(pr); }
                    continue;
                }
                await synchronizer.SelectLocalReward(reward);
            }
            if (!synchronizer.IsRewardsSetCompleted(set))
                synchronizer.SkipLocalRewardsSet();
        };

        // Initialize net ID serialization cache (needed for combat actions)
        try
        {
            ModelIdSerializationCache.Init();
            Console.Error.WriteLine("[INFO] ModelIdSerializationCache initialized");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] ModelIdSerializationCache.Init: {ex.Message}");
        }
    }

    private Player? CreatePlayer(string characterName)
    {
        var charModel = ModelDb.AllCharacters.FirstOrDefault(c =>
            string.Equals(c.Id.Entry, characterName, StringComparison.OrdinalIgnoreCase) ||
            string.Equals(c.GetType().Name, characterName, StringComparison.OrdinalIgnoreCase));
        if (charModel == null) return null;
        return Player.CreateForNewRun(charModel, UnlockState.all, 1uL);
    }

    private static void PatchCmdWait()
    {
        try
        {
            var harmony = new Harmony("sts2headless.cmdwait");
            // Find Cmd.Wait(float) — it's in MegaCrit.Sts2.Core.Commands namespace
            // Find Cmd type via CardPileCmd's assembly (both are in same namespace)
            var cmdPileType = typeof(MegaCrit.Sts2.Core.Commands.CardPileCmd);
            var cmdAsm = cmdPileType.Assembly;
            Type? cmdType = cmdAsm.GetType("MegaCrit.Sts2.Core.Commands.Cmd");
            // If not found by exact name, search by namespace + "Wait" method
            if (cmdType == null)
            {
                foreach (var t in cmdAsm.GetTypes())
                {
                    if (t.Namespace == "MegaCrit.Sts2.Core.Commands")
                    {
                        var waitM = t.GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.DeclaredOnly)
                            .Where(m => m.Name == "Wait").ToList();
                        if (waitM.Count > 0)
                        {
                            cmdType = t;
                            Console.Error.WriteLine($"[INFO] Found Wait() in {t.FullName}");
                            break;
                        }
                    }
                }
            }
            if (cmdType != null)
            {
                var waitMethod = cmdType.GetMethod("Wait",
                    System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static,
                    null, new[] { typeof(float) }, null);
                if (waitMethod != null)
                {
                    var prefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.CmdWaitPrefix),
                        System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                    if (prefix != null)
                    {
                        harmony.Patch(waitMethod, new HarmonyMethod(prefix));
                        Console.Error.WriteLine("[INFO] Patched Cmd.Wait() to no-op (prevents boss fight deadlocks)");
                    }
                }
                else
                {
                    // Try to find any Wait method
                    var methods = cmdType.GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)
                        .Where(m => m.Name == "Wait").ToList();
                    foreach (var m in methods)
                    {
                        Console.Error.WriteLine($"[INFO] Found Cmd.Wait({string.Join(",", m.GetParameters().Select(p => p.ParameterType.Name))})");
                        var prefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.CmdWaitPrefix),
                            System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                        if (prefix != null)
                        {
                            harmony.Patch(m, new HarmonyMethod(prefix));
                            Console.Error.WriteLine($"[INFO] Patched Cmd.Wait variant");
                        }
                    }
                }
            }
            else
            {
                Console.Error.WriteLine("[WARN] Could not find MegaCrit.Sts2.Core.Commands.Cmd type");
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] Failed to patch Cmd.Wait: {ex.Message}");
        }
    }

    private static void PatchTalkCmd()
    {
        try
        {
            var harmony = new Harmony("sts2headless.talkpatch");
            var talkType = typeof(CombatManager).Assembly.GetType("MegaCrit.Sts2.Core.Commands.TalkCmd");
            var playMethod = talkType?.GetMethods(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)
                .FirstOrDefault(m => m.Name == "Play");
            if (playMethod == null)
            {
                Console.Error.WriteLine("[WARN] Could not find TalkCmd.Play to patch");
                return;
            }
            var prefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.TalkCmdPlayPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (prefix != null)
            {
                harmony.Patch(playMethod, new HarmonyMethod(prefix));
                Console.Error.WriteLine("[INFO] Patched TalkCmd.Play() to no-op (prevents enemy-move VFX crash, issue #64)");
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] Failed to patch TalkCmd.Play: {ex.Message}");
        }
    }

    private static void PatchHeadlessDivergences()
    {
        try
        {
            var harmony = new Harmony("sts2headless.parity");
            var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public;

            // 1. CallingBell.GenerateRewards: bypass TestMode.IsOn hardcoded Anchor/GremlinHorn/MummifiedHand
            var cbMethod = typeof(MegaCrit.Sts2.Core.Models.Relics.CallingBell).GetMethod("GenerateRewards", flags);
            var cbPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.CallingBellGenerateRewardsPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (cbMethod != null && cbPrefix != null)
            {
                harmony.Patch(cbMethod, new HarmonyMethod(cbPrefix));
                Console.Error.WriteLine("[INFO] Patched CallingBell.GenerateRewards() for authentic random relics");
            }

            // 2. Cauldron.GenerateRewards: bypass TestMode.IsOn hardcoded 5 test potions
            var caMethod = typeof(MegaCrit.Sts2.Core.Models.Relics.Cauldron).GetMethod("GenerateRewards", flags);
            var caPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.CauldronGenerateRewardsPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (caMethod != null && caPrefix != null)
            {
                harmony.Patch(caMethod, new HarmonyMethod(caPrefix));
                Console.Error.WriteLine("[INFO] Patched Cauldron.GenerateRewards() for authentic random potions");
            }

            // 3. NCrystalSphereScreen.ShowScreen: capture minigame instance without Godot scene tree
            var csType = typeof(CombatManager).Assembly.GetType("MegaCrit.Sts2.Core.Nodes.Events.Custom.CrystalSphere.NCrystalSphereScreen");
            var csMethod = csType?.GetMethod("ShowScreen",
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            var csPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.CrystalSphereShowScreenPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (csMethod != null && csPrefix != null)
            {
                harmony.Patch(csMethod, new HarmonyMethod(csPrefix));
                Console.Error.WriteLine("[INFO] Patched NCrystalSphereScreen.ShowScreen() for headless Crystal Sphere minigame");
            }

            // 4. Trial.Accept & Trial.DoubleDown: bypass unguarded NEventRoom.Instance / NModalContainer.Instance
            var trialAccept = typeof(MegaCrit.Sts2.Core.Models.Events.Trial).GetMethod("Accept", flags);
            var trialAcceptPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.TrialAcceptPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (trialAccept != null && trialAcceptPrefix != null)
            {
                harmony.Patch(trialAccept, new HarmonyMethod(trialAcceptPrefix));
                Console.Error.WriteLine("[INFO] Patched Trial.Accept() for headless NEventRoom guard");
            }
            var trialDouble = typeof(MegaCrit.Sts2.Core.Models.Events.Trial).GetMethod("DoubleDown", flags);
            var trialDoublePrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.TrialDoubleDownPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (trialDouble != null && trialDoublePrefix != null)
            {
                harmony.Patch(trialDouble, new HarmonyMethod(trialDoublePrefix));
                Console.Error.WriteLine("[INFO] Patched Trial.DoubleDown() for headless abandon guard");
            }

            // 5. WaterfallOfObviousSecrets.EnterWaterfall: bypass unguarded NEventRoom.Instance.SetPortrait
            var wfMethod = typeof(MegaCrit.Sts2.Core.Models.Events.WaterfallOfObviousSecrets).GetMethod("EnterWaterfall", flags);
            var wfPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.WaterfallEnterPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (wfMethod != null && wfPrefix != null)
            {
                harmony.Patch(wfMethod, new HarmonyMethod(wfPrefix));
                Console.Error.WriteLine("[INFO] Patched WaterfallOfObviousSecrets.EnterWaterfall() for headless NEventRoom guard");
            }

            // 6. SoulNexus.AfterDeath(Creature): guard unguarded NCombatRoom.Instance.GetCreatureNode
            // (Must use DeclaredOnly + param type to avoid AmbiguousMatchException with AbstractModel.AfterDeath!)
            var snMethod = typeof(MegaCrit.Sts2.Core.Models.Monsters.SoulNexus).GetMethod(
                "AfterDeath",
                flags | System.Reflection.BindingFlags.DeclaredOnly,
                null,
                new[] { typeof(Creature) },
                null);
            var snPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.SoulNexusAfterDeathPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (snMethod != null && snPrefix != null)
            {
                harmony.Patch(snMethod, new HarmonyMethod(snPrefix));
                Console.Error.WriteLine("[INFO] Patched SoulNexus.AfterDeath(Creature) for headless NCombatRoom guard");
            }

            // 7. KaiserCrab arms (Crusher & Rocket) BeforeDeath: guard unguarded NAudioManager.Instance.PlayOneShot
            var audioDeathPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.KaiserArmBeforeDeathPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (audioDeathPrefix != null)
            {
                var crusherM = typeof(MegaCrit.Sts2.Core.Models.Monsters.Crusher).GetMethod("BeforeDeath", flags);
                var rocketM = typeof(MegaCrit.Sts2.Core.Models.Monsters.Rocket).GetMethod("BeforeDeath", flags);
                if (crusherM != null) harmony.Patch(crusherM, new HarmonyMethod(audioDeathPrefix));
                if (rocketM != null) harmony.Patch(rocketM, new HarmonyMethod(audioDeathPrefix));
                Console.Error.WriteLine("[INFO] Patched Crusher/Rocket.BeforeDeath() for headless NAudioManager guard");
            }

            // 8. NDebugAudioManager.Stop: no-op in headless (companion to NDebugAudioManager.Play)
            var dbgAudioType = typeof(CombatManager).Assembly.GetType("MegaCrit.Sts2.Core.Audio.Debug.NDebugAudioManager");
            var stopPrefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.NoOpVoidPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (dbgAudioType != null && stopPrefix != null)
            {
                foreach (var m in dbgAudioType.GetMethods(flags).Where(m => m.Name == "Stop"))
                    harmony.Patch(m, new HarmonyMethod(stopPrefix));
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] Failed to patch headless divergences: {ex.Message}");
        }
    }

    private static void PatchTaskYield()
    {
        try
        {
            var harmony = new Harmony("sts2headless.yieldpatch");

            // Patch YieldAwaitable.YieldAwaiter.IsCompleted to return true
            // This makes `await Task.Yield()` execute synchronously (continuation runs inline)
            var yieldAwaiterType = typeof(System.Runtime.CompilerServices.YieldAwaitable)
                .GetNestedType("YieldAwaiter");
            if (yieldAwaiterType != null)
            {
                var isCompletedProp = yieldAwaiterType.GetProperty("IsCompleted");
                if (isCompletedProp != null)
                {
                    var getter = isCompletedProp.GetGetMethod();
                    var prefix = typeof(YieldPatches).GetMethod(nameof(YieldPatches.IsCompletedPrefix),
                        System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                    if (getter != null && prefix != null)
                    {
                        harmony.Patch(getter, new HarmonyMethod(prefix));
                        Console.Error.WriteLine("[INFO] Patched Task.Yield() to be synchronous");
                    }
                }
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] Failed to patch Task.Yield: {ex.Message}");
        }
    }

    /// <summary>
    /// Card selector for headless mode — picks first available card for any selection prompt.
    /// Used by cards like Headbutt, Armaments, etc. that need player to choose a card.
    /// </summary>
    /// <summary>
    /// Card selector that creates a pending selection decision point.
    /// When the game needs the player to choose cards (upgrade, remove, transform, bundle pick),
    /// this stores the options and waits for the main loop to provide the answer.
    /// </summary>
    internal class HeadlessCardSelector : MegaCrit.Sts2.Core.TestSupport.ICardSelector
    {
        // Pending card selection — set by game engine, read by main loop
        public static LocString? CapturedPromptLoc;
        public List<CardModel>? PendingOptions { get; private set; }
        public int PendingMinSelect { get; private set; }
        public int PendingMaxSelect { get; private set; }
        public string PendingPrompt { get; private set; } = "";
        public LocString? PendingPromptLoc { get; private set; }
        private TaskCompletionSource<IEnumerable<CardModel>>? _pendingTcs;

        public bool HasPending => _pendingTcs != null && !_pendingTcs.Task.IsCompleted;

        public Task<IEnumerable<CardModel>> GetSelectedCards(
            IEnumerable<CardModel> options, int minSelect, int maxSelect)
        {
            var optList = options.ToList();
            if (optList.Count == 0)
                return Task.FromResult<IEnumerable<CardModel>>(Array.Empty<CardModel>());

            // If only one option and minSelect requires it, auto-select
            if (optList.Count == 1 && minSelect >= 1)
                return Task.FromResult<IEnumerable<CardModel>>(optList);

            // Store pending selection and wait
            PendingOptions = optList;
            PendingMinSelect = minSelect;
            PendingMaxSelect = maxSelect;
            PendingPromptLoc = CapturedPromptLoc;
            CapturedPromptLoc = null;
            _pendingTcs = new TaskCompletionSource<IEnumerable<CardModel>>();

            Console.Error.WriteLine($"[SIM] Card selection pending: {optList.Count} options, select {minSelect}-{maxSelect}");

            // Return the task — the main loop will complete it
            return _pendingTcs.Task;
        }

        public void ResolvePending(IEnumerable<CardModel> selected)
        {
            var tcs = _pendingTcs;
            PendingOptions = null;
            PendingPromptLoc = null;
            _pendingTcs = null;
            // Completing the task can immediately open another selection. Clear the
            // old prompt first so we cannot erase that new prompt on return.
            tcs?.TrySetResult(selected);
        }

        public void ResolvePendingByIndices(int[] indices)
        {
            if (PendingOptions == null) return;
            var selected = indices
                .Where(i => i >= 0 && i < PendingOptions.Count)
                .Select(i => PendingOptions[i])
                .ToList();
            ResolvePending(selected);
        }

        public void CancelPending()
        {
            ResolvePending(Array.Empty<CardModel>());
        }

        // Pending card reward from events (GetSelectedCardReward blocks until resolved)
        public List<MegaCrit.Sts2.Core.Entities.Cards.CardCreationResult>? PendingRewardCards { get; private set; }
        public List<CardRewardAlternative>? PendingRewardAlternatives { get; private set; }
        public bool PendingRewardCanSkip { get; private set; } = true;
        private ManualResetEventSlim? _rewardWait;
        private int _rewardChoice = -1;
        private int _rewardAltChoice = -1;

        public MegaCrit.Sts2.Core.TestSupport.CardRewardSelection GetSelectedCardReward(
            IReadOnlyList<MegaCrit.Sts2.Core.Entities.Cards.CardCreationResult> options,
            IReadOnlyList<CardRewardAlternative> alternatives)
        {
            if (options.Count == 0) return default;  // Skip

            PendingRewardCards = options.ToList();
            PendingRewardAlternatives = alternatives
                .Where(a => !string.Equals(a.OptionId, "Skip", StringComparison.OrdinalIgnoreCase))
                .ToList();
            PendingRewardCanSkip = alternatives.Any(a => string.Equals(a.OptionId, "Skip", StringComparison.OrdinalIgnoreCase));
            _rewardChoice = -1;
            _rewardAltChoice = -1;
            _rewardWait = new ManualResetEventSlim(false);

            Console.Error.WriteLine($"[SIM] Card reward pending: {options.Count} cards, {PendingRewardAlternatives.Count} alts (blocking)");
            _rewardWait.Wait(TimeSpan.FromSeconds(300));

            var choice = _rewardChoice;
            var altChoice = _rewardAltChoice;
            var savedAlts = PendingRewardAlternatives;
            PendingRewardCards = null;
            PendingRewardAlternatives = null;
            _rewardWait = null;

            if (altChoice >= 0 && savedAlts != null && altChoice < savedAlts.Count)
                return new MegaCrit.Sts2.Core.TestSupport.CardRewardSelection { alternative = savedAlts[altChoice] };
            if (choice >= 0 && choice < options.Count)
                return new MegaCrit.Sts2.Core.TestSupport.CardRewardSelection { card = options[choice].Card };
            return default;
        }

        public bool HasPendingReward => PendingRewardCards != null && _rewardWait is { IsSet: false };

        public void ResolveReward(int index)
        {
            _rewardChoice = index;
            _rewardAltChoice = -1;
            _rewardWait?.Set();
        }

        public void ResolveRewardAlternative(int altIndex)
        {
            _rewardChoice = -1;
            _rewardAltChoice = altIndex;
            _rewardWait?.Set();
        }

        public void SkipReward()
        {
            _rewardChoice = -1;
            _rewardAltChoice = -1;
            _rewardWait?.Set();
        }

        public void Reset()
        {
            var tcs = _pendingTcs;
            PendingOptions = null;
            PendingPromptLoc = null;
            CapturedPromptLoc = null;
            _pendingTcs = null;
            tcs?.TrySetResult(Array.Empty<CardModel>());

            var rw = _rewardWait;
            _rewardChoice = -1;
            _rewardAltChoice = -1;
            PendingRewardCards = null;
            PendingRewardAlternatives = null;
            _rewardWait = null;
            rw?.Set();
        }
    }

    internal static class YieldPatches
    {
        // Only suppress Task.Yield() when this flag is set (during end_turn processing)
        public static volatile bool SuppressYield;

        public static bool IsCompletedPrefix(ref bool __result)
        {
            if (SuppressYield)
            {
                __result = true;
                return false;
            }
            return true; // Let normal Yield behavior run
        }

        /// <summary>Harmony prefix: make Cmd.Wait() return completed task immediately (no-op in headless).</summary>
        public static bool CmdWaitPrefix(ref Task __result)
        {
            __result = Task.CompletedTask;
            return false; // Skip original method
        }

        /// <summary>
        /// Harmony prefix: no-op TalkCmd.Play (issue #64). The speech-bubble VFX
        /// (NSpeechBubbleVfx.Create + GetVfxContainer().AddChildSafely) NREs in headless,
        /// which derails enemy moves like BygoneEffigy.WakeMove mid enemy turn and forces
        /// the EndTurn nuclear fallback / false game_over. The bubble is purely cosmetic and
        /// its return value is ignored by callers, so returning null is safe.
        /// </summary>
        public static bool TalkCmdPlayPrefix(ref MegaCrit.Sts2.Core.Nodes.Vfx.NSpeechBubbleVfx? __result)
        {
            __result = null;
            return false; // Skip original method
        }

        public static bool CallingBellGenerateRewardsPrefix(
            MegaCrit.Sts2.Core.Models.Relics.CallingBell __instance,
            ref List<Reward> __result)
        {
            __result = new List<Reward>(3)
            {
                new RelicReward(MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Common, __instance.Owner),
                new RelicReward(MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Uncommon, __instance.Owner),
                new RelicReward(MegaCrit.Sts2.Core.Entities.Relics.RelicRarity.Rare, __instance.Owner),
            };
            return false;
        }

        public static bool CauldronGenerateRewardsPrefix(
            MegaCrit.Sts2.Core.Models.Relics.Cauldron __instance,
            ref List<Reward> __result)
        {
            int count = __instance.DynamicVars["Potions"].IntValue;
            var list = new List<Reward>(count);
            for (int i = 0; i < count; i++)
                list.Add(new PotionReward(__instance.Owner));
            __result = list;
            return false;
        }

        public static bool CrystalSphereShowScreenPrefix(
            MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent.CrystalSphereMinigame grid,
            ref MegaCrit.Sts2.Core.Nodes.Events.Custom.CrystalSphere.NCrystalSphereScreen? __result)
        {
            RunSimulator.ActiveCrystalSphere = grid;
            __result = null;
            return false;
        }

        public static bool NoOpVoidPrefix() => false;

        public static bool TrialAcceptPrefix(MegaCrit.Sts2.Core.Models.Events.Trial __instance, ref Task __result)
        {
            var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public;
            Func<Task> Bind(string name)
            {
                var mi = typeof(MegaCrit.Sts2.Core.Models.Events.Trial).GetMethod(name, flags)!;
                return () => (Task)mi.Invoke(__instance, null)!;
            }
            var rng = (MegaCrit.Sts2.Core.Random.Rng)typeof(EventModel).GetProperty("Rng", flags)!.GetValue(__instance)!;
            string entryName;
            MegaCrit.Sts2.Core.Events.EventOption[] opts;
            switch (rng.NextInt(3))
            {
                case 0:
                    entryName = "TRIAL.pages.MERCHANT.description";
                    opts = new[]
                    {
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("MerchantGuilty"), "TRIAL.pages.MERCHANT.options.GUILTY",
                            MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Regret>()),
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("MerchantInnocent"), "TRIAL.pages.MERCHANT.options.INNOCENT",
                            MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Shame>()),
                    };
                    break;
                case 1:
                    entryName = "TRIAL.pages.NOBLE.description";
                    opts = new[]
                    {
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("NobleGuilty"), "TRIAL.pages.NOBLE.options.GUILTY"),
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("NobleInnocent"), "TRIAL.pages.NOBLE.options.INNOCENT",
                            MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Regret>()),
                    };
                    break;
                default:
                    entryName = "TRIAL.pages.NONDESCRIPT.description";
                    opts = new[]
                    {
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("NondescriptGuilty"), "TRIAL.pages.NONDESCRIPT.options.GUILTY",
                            MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Doubt>()),
                        new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("NondescriptInnocent"), "TRIAL.pages.NONDESCRIPT.options.INNOCENT",
                            MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Doubt>()),
                    };
                    break;
            }
            var loc = new LocString("events", "TRIAL.trialFormat");
            loc.Add(new MegaCrit.Sts2.Core.Localization.DynamicVars.StringVar("TrialStory", new LocString("events", entryName).GetRawText()));
            var setState = typeof(EventModel).GetMethod("SetEventState", flags, null,
                new[] { typeof(LocString), typeof(IEnumerable<MegaCrit.Sts2.Core.Events.EventOption>) }, null);
            setState?.Invoke(__instance, new object[] { loc, opts });
            __result = Task.CompletedTask;
            return false;
        }

        public static bool TrialDoubleDownPrefix(ref Task __result)
        {
            RunManager.Instance.Abandon();
            __result = Task.CompletedTask;
            return false;
        }

        public static bool WaterfallEnterPrefix(MegaCrit.Sts2.Core.Models.Events.WaterfallOfObviousSecrets __instance, ref Task __result)
        {
            var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public;
            Func<Task> Bind(string name)
            {
                var mi = typeof(MegaCrit.Sts2.Core.Models.Events.WaterfallOfObviousSecrets).GetMethod(name, flags)!;
                return () => (Task)mi.Invoke(__instance, null)!;
            }
            var opt1 = new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("BeNice"), "WATERFALL_OF_OBVIOUS_SECRETS.pages.ENTER.options.BE_NICE",
                MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.DingyDagger>());
            var opt2 = new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("BeatUp"), "WATERFALL_OF_OBVIOUS_SECRETS.pages.ENTER.options.BEAT_UP",
                MegaCrit.Sts2.Core.HoverTips.HoverTipFactory.FromCardWithCardHoverTips<MegaCrit.Sts2.Core.Models.Cards.Guilty>());
            var opt3 = ((decimal)__instance.Owner.Gold >= __instance.DynamicVars["NegotiateCostKey"].BaseValue)
                ? new MegaCrit.Sts2.Core.Events.EventOption(__instance, Bind("Negotiate"), "WATERFALL_OF_OBVIOUS_SECRETS.pages.ENTER.options.NEGOTIATE")
                : new MegaCrit.Sts2.Core.Events.EventOption(__instance, null, "WATERFALL_OF_OBVIOUS_SECRETS.pages.ENTER.options.NEGOTIATE_LOCKED");
            var setState = typeof(EventModel).GetMethod("SetEventState", flags, null,
                new[] { typeof(LocString), typeof(IEnumerable<MegaCrit.Sts2.Core.Events.EventOption>) }, null);
            setState?.Invoke(__instance, new object[]
            {
                new LocString("events", "WATERFALL_OF_OBVIOUS_SECRETS.pages.ENTER.description"),
                new[] { opt1, opt2, opt3 }
            });
            __result = Task.CompletedTask;
            return false;
        }

        public static bool SoulNexusAfterDeathPrefix(MegaCrit.Sts2.Core.Models.Monsters.SoulNexus __instance)
        {
            if (MegaCrit.Sts2.Core.Nodes.Rooms.NCombatRoom.Instance == null)
                return false;
            return true;
        }

        public static bool KaiserArmBeforeDeathPrefix(ref Task __result)
        {
            if (MegaCrit.Sts2.Core.Nodes.Audio.NAudioManager.Instance == null)
            {
                __result = Task.CompletedTask;
                return false;
            }
            return true;
        }
    }

    private static Dictionary<string, LocTable>? _engLocTables;
    private static Dictionary<string, LocTable>? _zhsLocTables;

    private static Dictionary<string, LocTable> LoadLocTablesFromDir(string dir, Dictionary<string, LocTable>? fallbacks = null)
    {
        var tables = new Dictionary<string, LocTable>();
        if (!Directory.Exists(dir)) return tables;
        foreach (var file in Directory.GetFiles(dir, "*.json"))
        {
            try
            {
                var name = Path.GetFileNameWithoutExtension(file);
                var data = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, string>>(
                    File.ReadAllText(file));
                if (data != null)
                {
                    LocTable? fb = null;
                    fallbacks?.TryGetValue(name, out fb);
                    tables[name] = new LocTable(name, data, fb);
                }
            }
            catch { }
        }
        return tables;
    }

    private static void SyncLocManagerLanguage(string lang)
    {
        try
        {
            var inst = LocManager.Instance;
            if (inst == null) return;
            var isEn = string.Equals(lang, "en", StringComparison.OrdinalIgnoreCase) ||
                       string.Equals(lang, "eng", StringComparison.OrdinalIgnoreCase);
            var target = (!isEn && _zhsLocTables != null && _zhsLocTables.Count > 0)
                ? _zhsLocTables
                : _engLocTables;
            if (target != null && target.Count > 0)
            {
                var tablesField = typeof(LocManager).GetField("_tables",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                tablesField?.SetValue(inst, target);
            }
            var langProp = typeof(LocManager).GetProperty("Language",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
            try { langProp?.SetValue(inst, isEn ? "eng" : "zhs"); } catch { }
        }
        catch { }
    }

    private static void InitLocManager()
    {
        // Create a LocManager instance with stub tables via reflection.
        // LocManager.Initialize() fails because PlatformUtil isn't available,
        // and Harmony can't patch some LocString methods due to JIT issues.
        // Solution: create an uninitialized LocManager, set its _tables, and
        // use Harmony only for the simple LocTable.GetRawText fallback.
        try
        {
            // Create uninitialized LocManager and set Instance
            var instanceProp = typeof(LocManager).GetProperty("Instance",
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            var instance = System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(typeof(LocManager));
            instanceProp!.SetValue(null, instance);

            // Load REAL localization data from localization_eng/ and localization_zhs/ JSON files
            var tablesField = typeof(LocManager).GetField("_tables",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            var locRoot = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..");
            var engDir = Path.Combine(locRoot, "localization_eng");
            var zhsDir = Path.Combine(locRoot, "localization_zhs");
            _engLocTables = LoadLocTablesFromDir(engDir);
            _zhsLocTables = LoadLocTablesFromDir(zhsDir, _engLocTables);
            var tables = _engLocTables.Count > 0 ? _engLocTables : new Dictionary<string, LocTable>();
            if (tables.Count > 0)
            {
                Console.Error.WriteLine($"[INFO] Loaded {_engLocTables.Count} eng + {_zhsLocTables.Count} zhs localization tables");
            }
            else
            {
                Console.Error.WriteLine($"[WARN] Localization dir not found: {engDir}");
                // Fallback: empty tables
                var tableNames = new[] {
                    "achievements","acts","afflictions","ancients","ascension",
                    "bestiary","card_keywords","card_library","card_reward_ui",
                    "card_selection","cards","characters","combat_messages",
                    "credits","enchantments","encounters","epochs","eras",
                    "events","ftues","game_over_screen","gameplay_ui",
                    "inspect_relic_screen","intents","main_menu_ui","map",
                    "merchant_room","modifiers","monsters","orbs","potion_lab",
                    "potions","powers","relic_collection","relics","rest_site_ui",
                    "run_history","settings_ui","static_hover_tips","stats_screen",
                    "timeline","vfx"
                };
                foreach (var name in tableNames)
                    tables[name] = new LocTable(name, new Dictionary<string, string>());
                _engLocTables = tables;
            }
            tablesField!.SetValue(instance, tables);

            // Set Language
            var langProp = typeof(LocManager).GetProperty("Language",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
            try { langProp?.SetValue(instance, "eng"); } catch { }

            // Set CultureInfo
            var cultureProp = typeof(LocManager).GetProperty("CultureInfo",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
            try { cultureProp?.SetValue(instance, System.Globalization.CultureInfo.InvariantCulture); } catch { }

            // Initialize _smartFormatter — the game uses `new SmartFormatter()`
            try
            {
                var sfField = typeof(LocManager).GetField("_smartFormatter",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic);
                // Dump ALL fields (instance + static)
                foreach (var f in typeof(LocManager).GetFields(System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Public))
                    Console.Error.WriteLine($"[DEBUG] LocManager {(f.IsStatic?"static":"inst")} field: {f.Name} ({f.FieldType.Name})");
                Console.Error.WriteLine($"[DEBUG] sfField: {sfField?.Name ?? "null"} type: {sfField?.FieldType?.Name ?? "null"}");
                if (sfField != null)
                {
                    try
                    {
                        // List constructors to find the right one
                        var ctors = sfField.FieldType.GetConstructors(
                            System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
                        Console.Error.WriteLine($"[DEBUG] SmartFormatter has {ctors.Length} constructors:");
                        foreach (var ctor in ctors)
                        {
                            var ps = ctor.GetParameters();
                            Console.Error.WriteLine($"  ({string.Join(", ", ps.Select(p => $"{p.ParameterType.Name} {p.Name}"))})");
                        }
                        // Try the one with fewest params
                        var bestCtor = ctors.OrderBy(c => c.GetParameters().Length).First();
                        var args2 = bestCtor.GetParameters().Select(p =>
                            p.HasDefaultValue ? p.DefaultValue :
                            p.ParameterType.IsValueType ? Activator.CreateInstance(p.ParameterType) : null
                        ).ToArray();
                        var sf = bestCtor.Invoke(args2);
                        // Register extensions using the game's own LoadLocFormatters logic
                        // Call it via reflection on LocManager instance
                        try
                        {
                            var loadMethod = typeof(LocManager).GetMethod("LoadLocFormatters",
                                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                            if (loadMethod != null)
                            {
                                loadMethod.Invoke(instance, null);
                                Console.Error.WriteLine("[INFO] SmartFormatter initialized via LoadLocFormatters");
                            }
                            else
                            {
                                sfField.SetValue(null, sf);
                                Console.Error.WriteLine("[INFO] SmartFormatter set (no LoadLocFormatters found)");
                            }
                        }
                        catch (Exception lfEx)
                        {
                            sfField.SetValue(null, sf);
                            Console.Error.WriteLine($"[WARN] LoadLocFormatters failed: {lfEx.InnerException?.Message ?? lfEx.Message}");
                        }
                    }
                    catch (Exception sfEx)
                    {
                        Console.Error.WriteLine($"[WARN] SmartFormatter create failed: {sfEx.GetType().Name}: {sfEx.Message}");
                        if (sfEx.InnerException != null)
                            Console.Error.WriteLine($"  Inner: {sfEx.InnerException.GetType().Name}: {sfEx.InnerException.Message}");
                    }
                }
                else
                {
                    Console.Error.WriteLine("[WARN] _smartFormatter field not found in LocManager");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] _smartFormatter init: {ex.GetType().Name}: {ex.Message}\n{ex.InnerException?.Message}"); }

            // Initialize _engTables to point to _tables (avoid null ref in fallback)
            try
            {
                var engTablesField = typeof(LocManager).GetField("_engTables",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                engTablesField?.SetValue(instance, tables);
            }
            catch { }

            Console.Error.WriteLine("[INFO] LocManager initialized with stub tables");

            // Use Harmony to patch methods that need fallback behavior
            var harmony = new Harmony("sts2headless.locpatch");

            // With real loc data loaded, we only need fallback patches for:
            // 1. LocTable.GetRawText — return key for missing entries instead of throwing
            // 2. LocManager.SmartFormat — _smartFormatter is null, return raw text instead
            // We do NOT patch GetFormattedText/GetRawText on LocString anymore
            // so the real localization pipeline works (needed for Neow event etc.)

            var getRawText = typeof(LocTable).GetMethod("GetRawText",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public,
                null, new[] { typeof(string) }, null);
            var prefix = typeof(LocPatches).GetMethod(nameof(LocPatches.GetRawTextPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (getRawText != null && prefix != null)
            {
                harmony.Patch(getRawText, new HarmonyMethod(prefix));
                Console.Error.WriteLine("[INFO] Patched LocTable.GetRawText");
            }

            // Patch GetLocString to not throw
            var getLocString = typeof(LocTable).GetMethod("GetLocString");
            var glsPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.GetLocStringPrefix),
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (getLocString != null && glsPrefix != null)
            {
                try { harmony.Patch(getLocString, new HarmonyMethod(glsPrefix)); }
                catch (Exception ex4) { Console.Error.WriteLine($"[WARN] Failed to patch GetLocString: {ex4.Message}"); }
            }

            // Patch FromChooseABundleScreen to use our card selector
            try
            {
                var bundleMethod = typeof(MegaCrit.Sts2.Core.Commands.CardSelectCmd).GetMethod("FromChooseABundleScreen",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                var bundlePrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.BundleScreenPrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                if (bundleMethod != null && bundlePrefix != null)
                {
                    harmony.Patch(bundleMethod, new HarmonyMethod(bundlePrefix));
                    Console.Error.WriteLine("[INFO] Patched FromChooseABundleScreen");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] Bundle patch: {ex.Message}"); }

            // Capture CardSelectorPrefs.Prompt on CardSelectCmd.From* so card_select exports official prompts
            try
            {
                var prefsPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.CardSelectPrefsPrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                var handUpPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.FromHandForUpgradePrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                int patchedCount = 0;
                foreach (var m in typeof(MegaCrit.Sts2.Core.Commands.CardSelectCmd).GetMethods(
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public))
                {
                    if (prefsPrefix != null && m.GetParameters().Any(p =>
                        p.Name == "prefs" && p.ParameterType == typeof(MegaCrit.Sts2.Core.CardSelection.CardSelectorPrefs)))
                    {
                        harmony.Patch(m, new HarmonyMethod(prefsPrefix));
                        patchedCount++;
                    }
                    else if (handUpPrefix != null && m.Name == "FromHandForUpgrade")
                    {
                        harmony.Patch(m, new HarmonyMethod(handUpPrefix));
                        patchedCount++;
                    }
                }
                if (patchedCount > 0)
                    Console.Error.WriteLine($"[INFO] Patched {patchedCount} CardSelectCmd prompt capture hooks");
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] CardSelectCmd prompt patch: {ex.Message}"); }

            // Track permanent deck card upgrades via CardCmd.Upgrade(IEnumerable<CardModel>, CardPreviewStyle)
            try
            {
                var upgMethod = typeof(MegaCrit.Sts2.Core.Commands.CardCmd).GetMethod("Upgrade",
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public,
                    null,
                    new[] { typeof(IEnumerable<CardModel>), typeof(MegaCrit.Sts2.Core.Nodes.CommonUi.CardPreviewStyle) },
                    null);
                var upgPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.CardCmdUpgradePrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                var upgPostfix = typeof(LocPatches).GetMethod(nameof(LocPatches.CardCmdUpgradePostfix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                if (upgMethod != null && upgPrefix != null && upgPostfix != null)
                {
                    harmony.Patch(upgMethod, new HarmonyMethod(upgPrefix), new HarmonyMethod(upgPostfix));
                    Console.Error.WriteLine("[INFO] Patched CardCmd.Upgrade (deck upgrade tracking)");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] CardCmd.Upgrade patch: {ex.Message}"); }

            // Track authoritative victory/defeat from RunManager.OnEnded(bool isVictory)
            // (WinRun() calls GuaranteeKillAllPlayers() right after OnEnded(true), so Creature.IsDead alone cannot distinguish victory!)
            try
            {
                var onEnded = typeof(RunManager).GetMethod("OnEnded",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
                var onEndedPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.RunManagerOnEndedPrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                if (onEnded != null && onEndedPrefix != null)
                {
                    harmony.Patch(onEnded, new HarmonyMethod(onEndedPrefix));
                    Console.Error.WriteLine("[INFO] Patched RunManager.OnEnded (victory/defeat tracking)");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] RunManager.OnEnded patch: {ex.Message}"); }

            // Stub NDebugAudioManager.Instance + Play/Stop so events calling NDebugAudioManager.Instance.Play(...) don't NRE headless
            try
            {
                var damType = typeof(MegaCrit.Sts2.Core.Audio.Debug.NDebugAudioManager);
                var playPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.DebugAudioPlayPrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                var noopPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.NoOpPrefix),
                    System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                int patchedAudio = 0;
                foreach (var m in damType.GetMethods(System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public))
                {
                    if (m.Name == "Play" && playPrefix != null)
                    {
                        harmony.Patch(m, new HarmonyMethod(playPrefix));
                        patchedAudio++;
                    }
                    else if ((m.Name == "Stop" || m.Name == "StopAll") && noopPrefix != null)
                    {
                        harmony.Patch(m, new HarmonyMethod(noopPrefix));
                    }
                }
                if (patchedAudio > 0)
                {
                    var instField = damType.GetField("_instance", System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.NonPublic);
                    if (instField != null && instField.GetValue(null) == null)
                    {
                        instField.SetValue(null, System.Runtime.CompilerServices.RuntimeHelpers.GetUninitializedObject(damType));
                    }
                    Console.Error.WriteLine($"[INFO] Patched NDebugAudioManager.Play ({patchedAudio} overloads, headless no-op)");
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] NDebugAudioManager patch: {ex.Message}"); }

            // Patch Neutralize.OnPlay to avoid NullRef in DamageCmd.Attack().Execute()
            try
            {
                var neutralizeType = typeof(MegaCrit.Sts2.Core.Models.Cards.Neutralize);
                var neutralizeOnPlay = neutralizeType.GetMethod("OnPlay",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                if (neutralizeOnPlay != null)
                {
                    var neutPrefix = typeof(LocPatches).GetMethod(nameof(LocPatches.NeutralizePrefix),
                        System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
                    if (neutPrefix != null)
                    {
                        harmony.Patch(neutralizeOnPlay, new HarmonyMethod(neutPrefix));
                        Console.Error.WriteLine("[INFO] Patched Neutralize.OnPlay");
                    }
                }
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] Neutralize patch: {ex.Message}"); }

            // Patch HasEntry to always return true
            PatchMethod(harmony, typeof(LocTable), "HasEntry", nameof(LocPatches.HasEntryPrefix));

            // Patch IsLocalKey to always return true
            PatchMethod(harmony, typeof(LocTable), "IsLocalKey", nameof(LocPatches.HasEntryPrefix));

            // Patch LocString.Exists (static) to always return true
            var locStringExists = typeof(LocString).GetMethod("Exists",
                System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (locStringExists != null)
            {
                PatchMethod(harmony, locStringExists, nameof(LocPatches.HasEntryPrefix));
            }

            // Patch LocTable.GetLocStringsWithPrefix to return empty list
            PatchMethod(harmony, typeof(LocTable), "GetLocStringsWithPrefix", nameof(LocPatches.GetLocStringsWithPrefixPrefix));
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[WARN] InitLocManager failed: {ex.Message}");
        }
    }

    private static void PatchMethod(Harmony harmony, Type type, string methodName, string patchName)
    {
        try
        {
            var method = type.GetMethod(methodName, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static);
            PatchMethod(harmony, method, patchName);
        }
        catch (Exception ex) { Console.Error.WriteLine($"[WARN] Failed to patch {type.Name}.{methodName}: {ex.Message}"); }
    }

    private static void PatchMethod(Harmony harmony, System.Reflection.MethodInfo? method, string patchName)
    {
        if (method == null) return;
        try
        {
            var prefix = typeof(LocPatches).GetMethod(patchName, System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public);
            if (prefix != null) harmony.Patch(method, new HarmonyMethod(prefix));
        }
        catch (Exception ex) { Console.Error.WriteLine($"[WARN] Failed to patch {method.Name}: {ex.Message}"); }
    }

    internal static class LocPatches
    {
        public static bool RunEndedFlag;
        public static bool RunEndedVictory;

        private static readonly List<CardModel> _recentDeckUpgrades = new();

        public static void ClearRecentDeckUpgrades()
        {
            lock (_recentDeckUpgrades) { _recentDeckUpgrades.Clear(); }
        }

        public static List<CardModel> DrainRecentDeckUpgrades()
        {
            lock (_recentDeckUpgrades)
            {
                if (_recentDeckUpgrades.Count == 0) return new List<CardModel>();
                var copy = new List<CardModel>(_recentDeckUpgrades);
                _recentDeckUpgrades.Clear();
                return copy;
            }
        }

        public static void CardCmdUpgradePrefix(ref IEnumerable<CardModel>? cards, out List<CardModel> __state)
        {
            __state = new List<CardModel>();
            if (cards == null) return;
            var list = cards.ToList();
            cards = list;
            foreach (var c in list)
            {
                if (c != null && c.IsUpgradable && (c.CombatState == null || c.Pile?.Type == PileType.Deck))
                    __state.Add(c);
            }
        }

        public static void CardCmdUpgradePostfix(List<CardModel>? __state)
        {
            if (__state == null || __state.Count == 0) return;
            lock (_recentDeckUpgrades)
            {
                foreach (var c in __state)
                {
                    if (c != null && c.IsUpgraded)
                        _recentDeckUpgrades.Add(c);
                }
            }
        }

        public static void RunManagerOnEndedPrefix(bool isVictory)
        {
            RunEndedFlag = true;
            RunEndedVictory = isVictory;
        }

        public static bool DebugAudioPlayPrefix(ref int __result)
        {
            __result = 0;
            return false;
        }

        public static bool NoOpPrefix()
        {
            return false;
        }

        public static void CardSelectPrefsPrefix(MegaCrit.Sts2.Core.CardSelection.CardSelectorPrefs prefs)
        {
            RunSimulator.HeadlessCardSelector.CapturedPromptLoc = prefs.Prompt;
        }

        public static void FromHandForUpgradePrefix()
        {
            RunSimulator.HeadlessCardSelector.CapturedPromptLoc = new LocString("gameplay_ui", "CHOOSE_CARD_UPGRADE_HEADER");
        }

        private static readonly System.Reflection.FieldInfo? LocTableTranslationsField =
            typeof(LocTable).GetField("_translations", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
        private static readonly System.Reflection.FieldInfo? LocTableFallbackField =
            typeof(LocTable).GetField("_fallback", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);

        public static bool GetRawTextPrefix(LocTable __instance, string key, ref string __result)
        {
            // Look up real localized translation directly (LocTable.HasEntry is patched to true, so bypass it)
            var cur = __instance;
            while (cur != null && !string.IsNullOrEmpty(key))
            {
                if (LocTableTranslationsField?.GetValue(cur) is Dictionary<string, string> dict &&
                    dict.TryGetValue(key, out var val))
                {
                    __result = val;
                    return false;
                }
                cur = LocTableFallbackField?.GetValue(cur) as LocTable;
            }
            __result = key ?? "";
            return false;
        }

        public static bool GetFormattedTextPrefix(LocString __instance, ref string __result)
        {
            __result = __instance?.LocEntryKey ?? "";
            return false;
        }

        public static bool GetRawTextInstancePrefix(LocString __instance, ref string __result)
        {
            __result = __instance?.LocEntryKey ?? "";
            return false;
        }


        /// <summary>Harmony prefix: replace Neutralize.OnPlay with safe damage+weak.</summary>
        public static bool NeutralizePrefix(CardModel __instance, ref Task __result,
            PlayerChoiceContext choiceContext, CardPlay cardPlay)
        {
            if (cardPlay.Target == null) { __result = Task.CompletedTask; return false; }
            __result = NeutralizeSafe(__instance, choiceContext, cardPlay);
            return false;
        }

        private static async Task NeutralizeSafe(CardModel card, PlayerChoiceContext ctx, CardPlay play)
        {
            try
            {
                await CreatureCmd.Damage(ctx, play.Target!, card.DynamicVars.Damage, card, play);
                await PowerCmd.Apply<WeakPower>(ctx, play.Target!, card.DynamicVars["WeakPower"].BaseValue,
                    card.Owner.Creature, card, false);
            }
            catch (Exception ex) { Console.Error.WriteLine($"[WARN] Neutralize safe: {ex.Message}"); }
        }

        public static bool HasEntryPrefix(ref bool __result)
        {
            __result = true;
            return false;
        }

        public static bool GetLocStringPrefix(LocTable __instance, string key, ref LocString __result)
        {
            var nameField = typeof(LocTable).GetField("_name",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            var tableName = nameField?.GetValue(__instance) as string ?? "_unknown";
            __result = new LocString(tableName, key);
            return false;
        }

        /// <summary>
        /// Intercept bundle selection — store bundles and wait for player to pick a pack index.
        /// </summary>
        public static bool BundleScreenPrefix(
            MegaCrit.Sts2.Core.Entities.Players.Player player,
            IReadOnlyList<IReadOnlyList<CardModel>> bundles,
            ref Task<IEnumerable<CardModel>> __result)
        {
            if (bundles.Count == 0)
            {
                __result = Task.FromResult<IEnumerable<CardModel>>(Array.Empty<CardModel>());
                return false;
            }

            // Store pending bundles for the main loop to present
            var sim = _bundleSimRef;
            if (sim != null)
            {
                sim._pendingBundles = bundles;
                sim._pendingBundleTcs = new TaskCompletionSource<IEnumerable<CardModel>>();
                Console.Error.WriteLine($"[SIM] Bundle selection pending: {bundles.Count} packs");

                __result = sim._pendingBundleTcs.Task;
                return false;
            }

            __result = Task.FromResult<IEnumerable<CardModel>>(bundles[0]);
            return false;
        }

        // Static reference so Harmony patch can access the simulator instance
        internal static RunSimulator? _bundleSimRef;

        public static bool GetLocStringsWithPrefixPrefix(ref IReadOnlyList<LocString> __result)
        {
            __result = new List<LocString>();
            return false;
        }
    }

    private static void Log(string message)
    {
        Console.Error.WriteLine($"[SIM] {message}");
    }

    private static Dictionary<string, object?> Error(string message) =>
        new() { ["type"] = "error", ["message"] = message };

    private static Dictionary<string, object?> ErrorWithTrace(string context, Exception ex)
    {
        var inner = ex;
        while (inner.InnerException != null) inner = inner.InnerException;
        return new Dictionary<string, object?>
        {
            ["type"] = "error",
            ["message"] = $"{context}: {inner.GetType().Name}: {inner.Message}",
            ["stack_trace"] = inner.StackTrace,
        };
    }

    public Dictionary<string, object?> GetFullMap()
    {
        if (_runState?.Map == null)
            return Error("No map available");

        var map = _runState.Map;
        var rows = new List<List<Dictionary<string, object?>>>();
        var currentCoord = _runState.CurrentMapCoord;
        var visited = _runState.VisitedMapCoords;

        for (int row = 0; row < map.GetRowCount(); row++)
        {
            var rowNodes = new List<Dictionary<string, object?>>();
            foreach (var point in map.GetPointsInRow(row))
            {
                if (point == null) continue;
                var children = point.Children?.Select(ch => new Dictionary<string, object?>
                {
                    ["col"] = (int)ch.coord.col,
                    ["row"] = (int)ch.coord.row,
                }).ToList();

                var isVisited = visited?.Any(v => v.col == point.coord.col && v.row == point.coord.row) ?? false;
                var isCurrent = currentCoord.HasValue &&
                    currentCoord.Value.col == point.coord.col && currentCoord.Value.row == point.coord.row;

                rowNodes.Add(new Dictionary<string, object?>
                {
                    ["col"] = (int)point.coord.col,
                    ["row"] = (int)point.coord.row,
                    ["type"] = point.PointType.ToString(),
                    ["children"] = children,
                    ["visited"] = isVisited,
                    ["current"] = isCurrent,
                });
            }
            if (rowNodes.Count > 0)
                rows.Add(rowNodes);
        }

        // Boss node (preserve children/visited/current so Double Boss edge Boss1 -> Boss2 renders)
        var bossVisited = visited?.Any(v => v.col == map.BossMapPoint.coord.col && v.row == map.BossMapPoint.coord.row) ?? false;
        var bossCurrent = currentCoord.HasValue &&
            currentCoord.Value.col == map.BossMapPoint.coord.col && currentCoord.Value.row == map.BossMapPoint.coord.row;
        var bossChildren = map.BossMapPoint.Children?.Select(ch => new Dictionary<string, object?>
        {
            ["col"] = (int)ch.coord.col,
            ["row"] = (int)ch.coord.row,
        }).ToList();

        var bossNode = new Dictionary<string, object?>
        {
            ["col"] = (int)map.BossMapPoint.coord.col,
            ["row"] = (int)map.BossMapPoint.coord.row,
            ["type"] = map.BossMapPoint.PointType.ToString(),
            ["children"] = bossChildren,
            ["visited"] = bossVisited,
            ["current"] = bossCurrent,
        };

        try
        {
            var bossIdEntry = _runState.Act?.BossEncounter?.Id?.Entry;
            if (!string.IsNullOrEmpty(bossIdEntry))
            {
                bossNode["id"] = bossIdEntry;
                bossNode["name"] = ResolveBossTitle(bossIdEntry);
            }
        }
        catch { }

        // Optional Second Boss node — ONLY populated when sts2.dll's map actually has SecondBossMapPoint (e.g. A10+ Act 3)
        Dictionary<string, object?>? secondBossNode = null;
        if (map.SecondBossMapPoint != null)
        {
            var sbPoint = map.SecondBossMapPoint;
            var sbVisited = visited?.Any(v => v.col == sbPoint.coord.col && v.row == sbPoint.coord.row) ?? false;
            var sbCurrent = currentCoord.HasValue &&
                currentCoord.Value.col == sbPoint.coord.col && currentCoord.Value.row == sbPoint.coord.row;
            secondBossNode = new Dictionary<string, object?>
            {
                ["col"] = (int)sbPoint.coord.col,
                ["row"] = (int)sbPoint.coord.row,
                ["type"] = sbPoint.PointType.ToString(),
                ["children"] = new List<Dictionary<string, object?>>(),
                ["visited"] = sbVisited,
                ["current"] = sbCurrent,
            };
            try
            {
                var sbIdEntry = _runState.Act?.SecondBossEncounter?.Id?.Entry;
                if (!string.IsNullOrEmpty(sbIdEntry))
                {
                    secondBossNode["id"] = sbIdEntry;
                    secondBossNode["name"] = ResolveBossTitle(sbIdEntry);
                }
            }
            catch { }
        }

        var mapResult = new Dictionary<string, object?>
        {
            ["type"] = "map",
            ["context"] = RunContext(),
            ["rows"] = rows,
            ["boss"] = bossNode,
            ["current_coord"] = currentCoord.HasValue ? new Dictionary<string, object?>
            {
                ["col"] = (int)currentCoord.Value.col,
                ["row"] = (int)currentCoord.Value.row,
            } : null,
        };
        if (secondBossNode != null)
            mapResult["second_boss"] = secondBossNode;
        return mapResult;
    }

    public void CleanUp()
    {
        try
        {
            _cardSelector.Reset();
            var oldBundleTcs = _pendingBundleTcs;
            _pendingBundles = null;
            _pendingBundleTcs = null;
            oldBundleTcs?.TrySetResult(Array.Empty<CardModel>());
            _pendingEventOptionTask = null;
            if (RunManager.Instance.IsInProgress)
                RunManager.Instance.CleanUp(graceful: true);
            _runState = null;
            _combatTurnTimedOut = false;
            _rewardsProcessed = false;
            _pendingRewards = null;
            _lastCollectedRewards = null;
            _pendingCardReward = null;
            _pendingCardRewardQueue.Clear();
            _pendingInteractiveRewards.Clear();
            _pendingBackgroundRewardTask = null;
            _fakeMerchantLeft = false;
            _pendingCardAlternatives.Clear();
            _pendingPotionRewards.Clear();
            lock (_pendingCustomPotionRewards) { _pendingCustomPotionRewards.Clear(); }
            ActiveCrystalSphere = null;
            _lastTreasureLoot = null;
            LocPatches.RunEndedFlag = false;
            LocPatches.RunEndedVictory = false;
            _turnStarted.Reset();
            _combatEnded.Reset();
        }
        catch (Exception ex)
        {
            Log($"CleanUp exception: {ex.Message}");
        }
    }

    #endregion
}
