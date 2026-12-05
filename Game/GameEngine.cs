using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace JulSparet.Game;

/// <summary>
/// The whole game: one state, one lock. Every rule lives here; the hub only forwards calls and
/// sends out the views. The state is written to state.json after each change so a restart
/// mid-evening keeps the scores.
/// </summary>
public class GameEngine
{
    const int MaxTeams = 16;

    static readonly string[] Colors =
        ["#e63946", "#2a9d8f", "#f4a261", "#4ea8de", "#9b5de5", "#f15bb5", "#8ac926", "#ffca3a"];

    static readonly JsonSerializerOptions Json = new()
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter() },
    };

    readonly Lock _lock = new();
    readonly string _statePath;
    readonly string _contentPath;
    readonly Stack<string> _undo = new();
    readonly Dictionary<string, string> _connections = []; // connection id -> team id
    readonly ILogger<GameEngine> _log;
    GameState _s;
    Quiz _quiz;

    public string LanUrl { get; set; } = "";

    public GameEngine(IWebHostEnvironment env, ILogger<GameEngine> log)
    {
        _log = log;
        _statePath = Path.Combine(env.ContentRootPath, "state.json");
        _contentPath = Path.Combine(env.ContentRootPath, "content", "quiz.json");
        _quiz = Quiz.Load(_contentPath);
        _s = LoadState();
        Save();
    }

    public string HostPin => _s.HostPin;

    public bool CheckPin(string? pin) =>
        pin is not null && CryptographicOperations.FixedTimeEquals(
            System.Text.Encoding.UTF8.GetBytes(pin), System.Text.Encoding.UTF8.GetBytes(_s.HostPin));

    Round? Round => _s.RoundIndex >= 0 && _s.RoundIndex < _quiz.Rounds.Count ? _quiz.Rounds[_s.RoundIndex] : null;

    // The question, or block of questions, that is on screen.
    QuizUnit Unit => Round!.Units.FirstOrDefault(u => u.Start <= _s.QuestionIndex && _s.QuestionIndex < u.Start + u.Count)
                     ?? new QuizUnit(_s.QuestionIndex, 1);

    // ---------------------------------------------------------------- connections

    /// <summary>Binds a connection to the team its token belongs to. Null when the token is unknown.</summary>
    public string? Connect(string connectionId, string? token)
    {
        lock (_lock)
        {
            var team = _s.Teams.FirstOrDefault(t => t.Token == token);
            if (team is null) return null;
            _connections[connectionId] = team.Id;
            return team.Id;
        }
    }

    public bool Disconnect(string connectionId)
    {
        lock (_lock) return _connections.Remove(connectionId);
    }

    public List<string> TeamIds()
    {
        lock (_lock) return _s.Teams.Select(t => t.Id).ToList();
    }

    // ---------------------------------------------------------------- teams coming and going

    public void AddTeam(string? name)
    {
        lock (_lock)
        {
            name = (name ?? "").Trim();
            if (name.Length == 0) name = $"Lag {_s.NextTeamNumber}";
            NewTeam(name);
            Save();
        }
    }

    /// <summary>A team signing itself up from the lobby page, while the game is open and not started.</summary>
    public JoinResult CreateTeam(string? name)
    {
        lock (_lock)
        {
            if (!_s.Open || _s.Phase != Phase.Lobby)
                return new(null, "Spelet tar inte emot nya lag just nu.");
            name = (name ?? "").Trim();
            if (name.Length == 0) return new(null, "Skriv ett lagnamn.");
            if (_s.Teams.Any(t => string.Equals(t.Name, name, StringComparison.OrdinalIgnoreCase)))
                return new(null, "Det lagnamnet är upptaget.");
            if (_s.Teams.Count >= MaxTeams) return new(null, "Det är fullt – prata med spelledaren.");
            var team = NewTeam(name);
            Save();
            return new(team.Token, null);
        }
    }

    Team NewTeam(string name)
    {
        if (name.Length > 24) name = name[..24];
        var team = new Team
        {
            // Ids are never reused, so a phone from an earlier game cannot land in a new team.
            Id = "t" + _s.NextTeamNumber,
            Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(6)).ToLowerInvariant(),
            Name = name,
            Color = Colors[(_s.NextTeamNumber - 1) % Colors.Length],
        };
        _s.Teams.Add(team);
        _s.NextTeamNumber++;
        return team;
    }

    public void RemoveTeam(string teamId)
    {
        lock (_lock)
        {
            Push();
            _s.Teams.RemoveAll(t => t.Id == teamId);
            _s.JourneyAnswers.Remove(teamId);
            _s.Answers.Remove(teamId);
            foreach (var c in _connections.Where(c => c.Value == teamId).Select(c => c.Key).ToList())
                _connections.Remove(c);
            Save();
        }
    }

    /// <summary>
    /// A fresh game: no teams, no scores, open for teams to sign up. Returns the ids of the
    /// teams that were removed so their phones can be sent back to the lobby.
    /// </summary>
    public List<string> NewGame()
    {
        lock (_lock)
        {
            Push();
            var removed = _s.Teams.Select(t => t.Id).ToList();
            _s.Teams.Clear();
            _connections.Clear();
            StartRound(0);
            _s.Phase = Phase.Lobby;
            _s.Open = true;
            Save();
            return removed;
        }
    }

    /// <summary>Back to the lobby with the same teams and zeroed scores.</summary>
    public void ResetGame()
    {
        lock (_lock)
        {
            Push();
            foreach (var t in _s.Teams) t.Score = 0;
            StartRound(0);
            _s.Phase = Phase.Lobby;
            Save();
        }
    }

    public void AdjustScore(string teamId, int delta)
    {
        lock (_lock)
        {
            var team = _s.Teams.FirstOrDefault(t => t.Id == teamId);
            if (team is null) return;
            Push();
            team.Score += delta;
            Save();
        }
    }

    // ---------------------------------------------------------------- host: flow

    /// <summary>The one "next" button: what it does depends on where the game is.</summary>
    public void Next()
    {
        lock (_lock)
        {
            var before = JsonSerializer.Serialize(_s, Json);
            switch (_s.Phase)
            {
                case Phase.Lobby:
                    if (_s.Teams.Count == 0 || _quiz.Rounds.Count == 0) return;
                    StartRound(0);
                    break;
                case Phase.RoundIntro:
                    _s.Phase = Phase.Journey;
                    _s.ClueIndex = 0;
                    break;
                case Phase.Journey:
                    if (_s.ClueIndex < Round!.Clues.Count - 1) _s.ClueIndex++;
                    else EndJourney();
                    break;
                case Phase.JourneyClosed:
                    AwardJourney();
                    break;
                case Phase.Revealed:
                    OpenQuestion(0);
                    break;
                case Phase.Question:
                    if (!_s.QuestionSent) { _s.QuestionSent = true; break; }   // read out first, then sent to the phones
                    var current = Round!.AllQuestions[_s.QuestionIndex];
                    if (current.Type == "who" && current.Clues is not null && _s.QuestionClue < current.Clues.Count - 1) _s.QuestionClue++;
                    else OpenQuestion(Unit.Start + Unit.Count);   // past the last one the round is closed
                    break;
                case Phase.Standings:
                    if (_s.RoundIndex + 1 < _quiz.Rounds.Count) StartRound(_s.RoundIndex + 1);
                    else StartGrading();
                    break;
                case Phase.Grading:
                    AwardUnit();
                    var at = Round!.Units.FindIndex(u => u.Start == _s.QuestionIndex);
                    if (!MoveGrading(_s.RoundIndex, at + 1)) _s.Phase = Phase.Final;
                    break;
                default:
                    return; // Final is the end
            }
            _undo.Push(before);
            Save();
        }
    }

    void StartRound(int index)
    {
        _s.RoundIndex = index;
        _s.Phase = Phase.RoundIntro;
        _s.ClueIndex = 0;
        _s.JourneyAnswers.Clear();
        _s.QuestionIndex = 0;
        _s.QuestionClue = 0;
        if (index == 0) _s.Answers.Clear();   // a new game; later rounds keep what has been answered
    }

    // ---------------------------------------------------------------- the journey

    /// <summary>
    /// A team's guess at the destination. It can be sent at any time during the journey and is
    /// worth what the clue on screen is worth. Sending a new one replaces the old, at the points
    /// of the clue showing now, so a change of mind costs the difference.
    /// </summary>
    public bool SubmitJourney(string teamId, string? text)
    {
        lock (_lock)
        {
            if (_s.Phase != Phase.Journey || _s.Teams.All(t => t.Id != teamId)) return false;
            text = (text ?? "").Trim();
            if (text.Length == 0) return false;
            if (text.Length > 80) text = text[..80];
            _s.JourneyAnswers[teamId] = new JourneyAnswer { Text = text, Points = Round!.Clues[_s.ClueIndex].Points };
            Save();
            return true;
        }
    }

    /// <summary>Ends the journey before the last clue, for when every team has already answered.</summary>
    public void CloseJourney()
    {
        lock (_lock)
        {
            if (_s.Phase != Phase.Journey) return;
            Push();
            EndJourney();
            Save();
        }
    }

    void EndJourney()
    {
        var r = Round!;
        foreach (var a in _s.JourneyAnswers.Values)
            if (IsSame(a.Text, r.Destination, r.Accept)) a.Correct = true; // the host can still change it
        _s.Phase = Phase.JourneyClosed;
    }

    public void GradeJourney(string teamId, bool correct)
    {
        lock (_lock)
        {
            if (_s.Phase != Phase.JourneyClosed) return;
            if (!_s.JourneyAnswers.TryGetValue(teamId, out var a)) return;
            a.Correct = correct;
            Save();
        }
    }

    void AwardJourney()
    {
        foreach (var team in _s.Teams)
            if (_s.JourneyAnswers.TryGetValue(team.Id, out var a) && a.Correct == true)
                team.Score += a.Points;
        _s.Phase = Phase.Revealed;
    }

    // ---------------------------------------------------------------- questions

    // The answers to one question. They are kept under "round:question" for the whole evening.
    Dictionary<string, TeamAnswer> AnswersFor(int round, int index, bool create = false)
    {
        var key = $"{round}:{index}";
        if (_s.Answers.TryGetValue(key, out var answers)) return answers;
        answers = [];
        if (create) _s.Answers[key] = answers;
        return answers;
    }

    /// <summary>Puts the question, or block, that starts at index on screen. Past the last one the round is closed.</summary>
    void OpenQuestion(int index)
    {
        if (index >= Round!.AllQuestions.Count)
        {
            _s.Phase = Phase.Standings;
            return;
        }
        _s.QuestionIndex = index;
        _s.QuestionClue = 0;
        _s.QuestionSent = false;
        _s.Phase = Phase.Question;
    }

    /// <summary>
    /// An answer to any question the host has opened in this round: the one on screen or an earlier
    /// one, so a team can go back and change its mind until the round is closed. An empty text
    /// takes the answer back. A "who" question can only be answered while it is on screen, since
    /// its answer is locked at the points of the clue showing.
    /// </summary>
    public bool SubmitAnswer(string teamId, int index, string? text)
    {
        lock (_lock)
        {
            if (_s.Phase != Phase.Question || _s.Teams.All(t => t.Id != teamId)) return false;
            var unit = Unit;
            var open = _s.QuestionSent ? unit.Start + unit.Count : unit.Start;   // what the phones have been sent
            if (index < 0 || index >= open) return false;
            var q = Round!.AllQuestions[index];
            if (!Clean(q, ref text)) return false;
            int? awarded = null;
            if (q.Type == "who")
            {
                if (index != _s.QuestionIndex) return false;
                if (q.Clues is { Count: > 0 }) awarded = q.Clues[Math.Min(_s.QuestionClue, q.Clues.Count - 1)].Points;
            }
            var answers = AnswersFor(_s.RoundIndex, index, create: true);
            if (text!.Length == 0) answers.Remove(teamId);
            else answers[teamId] = new TeamAnswer { Text = text, Awarded = awarded };
            Save();
            return true;
        }
    }

    // Trims an answer and checks that it is one the question can take.
    static bool Clean(Question q, ref string? text)
    {
        text = (text ?? "").Trim();
        var limit = q.Type == "fill" ? 600 : 200;
        if (text.Length > limit) text = text[..limit];
        if (q.Type == "fill" && text.Split(FillSeparator).All(string.IsNullOrWhiteSpace)) text = ""; // nothing filled in
        if (q.Type == "choice" && text.Length > 0 && !(q.Options?.Contains(text) ?? false)) return false;
        if (q.Type == "number" && text.Length > 0 && !TryNumber(text, out _)) return false;
        if (q.Type == "list") text = string.Join("; ", SplitList(text).Take(q.Max)); // no more than the question allows
        return true;
    }

    // ---------------------------------------------------------------- grading, after the last round

    void StartGrading()
    {
        for (var r = 0; r < _quiz.Rounds.Count; r++)
            for (var i = 0; i < _quiz.Rounds[r].AllQuestions.Count; i++)
                AutoGrade(_quiz.Rounds[r].AllQuestions[i], AnswersFor(r, i));
        _s.Phase = MoveGrading(0, 0) ? Phase.Grading : Phase.Final;
    }

    // Points the grading at a block of a round, or at the first block of the next round that has one.
    bool MoveGrading(int round, int unit)
    {
        for (var r = round; r < _quiz.Rounds.Count; r++, unit = 0)
        {
            if (unit < 0 || unit >= _quiz.Rounds[r].Units.Count) continue;
            _s.RoundIndex = r;
            _s.QuestionIndex = _quiz.Rounds[r].Units[unit].Start;
            return true;
        }
        return false;
    }

    // Marks what can be marked without the host. Free text that is not an exact hit is left for the host.
    static void AutoGrade(Question q, Dictionary<string, TeamAnswer> answers)
    {
        switch (q.Type)
        {
            case "choice":
            case "order":
                foreach (var a in answers.Values) a.Correct = Normalize(a.Text) == Normalize(q.Answer);
                break;

            case "number":
                // Closest wins; teams the same distance away share it.
                if (!TryNumber(q.Answer, out var right)) break;
                var best = answers.Values
                    .Select(a => TryNumber(a.Text, out var v) ? Math.Abs(v - right) : double.MaxValue)
                    .DefaultIfEmpty(double.MaxValue).Min();
                foreach (var a in answers.Values)
                    a.Correct = TryNumber(a.Text, out var v) && Math.Abs(Math.Abs(v - right) - best) < 1e-9;
                break;

            case "list":
                // One point for each different item on the list; the host can adjust the count.
                foreach (var a in answers.Values)
                {
                    var hits = (q.Items ?? [])
                        .Count(item => SplitList(a.Text).Any(given => Normalize(given) == Normalize(item)));
                    a.Awarded = hits;
                    a.Correct = hits > 0;
                }
                break;

            case "fill":
                // The gaps are answered in order, split by a bar; one point for each that is right.
                var gaps = (q.Slots ?? []).Where(s => !s.Given).ToList();
                foreach (var a in answers.Values)
                {
                    var given = a.Text.Split(FillSeparator).Select(p => p.Trim()).ToList();
                    var hits = gaps.Where((gap, i) => i < given.Count && IsSame(given[i], gap.Answer, gap.Accept)).Count();
                    a.Awarded = hits;
                    a.Correct = hits > 0;
                }
                break;

            default:
                // Free text and "who": an exact hit needs no judging, the rest is the host's call.
                foreach (var a in answers.Values)
                    if (IsSame(a.Text, q.Answer, q.Accept)) a.Correct = true;
                break;
        }
    }

    // The answers a grading call is about: a question of the block being graded.
    Dictionary<string, TeamAnswer>? Gradable(int index)
    {
        if (_s.Phase != Phase.Grading) return null;
        var unit = Unit;
        return index >= unit.Start && index < unit.Start + unit.Count ? AnswersFor(_s.RoundIndex, index) : null;
    }

    public void Grade(string teamId, int index, bool correct)
    {
        lock (_lock)
        {
            if (Gradable(index) is not { } answers || !answers.TryGetValue(teamId, out var a)) return;
            a.Correct = correct;
            Save();
        }
    }

    /// <summary>The host's own count of a team's hits in a "list" question.</summary>
    public void SetAwarded(string teamId, int index, int points)
    {
        lock (_lock)
        {
            if (Gradable(index) is not { } answers) return;
            var q = Round!.AllQuestions[index];
            if (q.Type is not ("list" or "fill") || !answers.TryGetValue(teamId, out var a)) return;
            a.Awarded = Math.Clamp(points, 0, q.Max);
            a.Correct = a.Awarded > 0;
            Save();
        }
    }

    static IEnumerable<string> SplitList(string text) =>
        text.Split(ListSeparators, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .DistinctBy(Normalize);

    static readonly char[] ListSeparators = [';', ',', (char)10];

    // What separates the gaps of a "fill" answer, in the order of the gaps.
    const char FillSeparator = '|';

    // Deals out the points of the block that has just been graded.
    void AwardUnit()
    {
        var unit = Unit;
        foreach (var team in _s.Teams)
            for (var i = unit.Start; i < unit.Start + unit.Count; i++)
                if (AnswersFor(_s.RoundIndex, i).TryGetValue(team.Id, out var a) && a.Correct == true)
                    team.Score += a.Awarded ?? Round!.AllQuestions[i].Points;
    }

    static bool IsSame(string given, string answer, List<string>? accept)
    {
        var g = Normalize(given);
        if (g.Length == 0) return false;
        return Normalize(answer) == g || (accept?.Any(a => Normalize(a) == g) ?? false);
    }

    static string Normalize(string s) =>
        new(s.ToLowerInvariant().Where(char.IsLetterOrDigit).ToArray());

    // "190", "190,5", "1 000": people type numbers the Swedish way.
    static bool TryNumber(string s, out double value) =>
        double.TryParse(
            new string(s.Where(c => !char.IsWhiteSpace(c)).ToArray()).Replace(',', '.'),
            NumberStyles.Float, CultureInfo.InvariantCulture, out value);

    // ---------------------------------------------------------------- undo, content

    public void Undo()
    {
        lock (_lock)
        {
            if (_undo.Count == 0) return;
            var now = _s;
            var back = JsonSerializer.Deserialize<GameState>(_undo.Pop(), Json)!;
            back.HostPin = now.HostPin;

            // Undo takes back the host's step, not what the teams have sent in meanwhile: going
            // back a clue, or reopening a question, keeps the answers that are already in.
            if (back.RoundIndex == now.RoundIndex)
            {
                if (back.Phase == Phase.Journey && now.Phase is Phase.Journey or Phase.JourneyClosed)
                {
                    back.JourneyAnswers = now.JourneyAnswers;
                    foreach (var a in back.JourneyAnswers.Values) a.Correct = null;
                }
            }
            // Nothing is graded before the end, so until then the answers are simply the teams' own.
            if (back.Phase < Phase.Grading && now.Phase < Phase.Grading && back.Phase != Phase.Lobby)
                back.Answers = now.Answers;
            _s = back;
            Save();
        }
    }

    /// <summary>Re-reads content/quiz.json. Returns an error text when the file does not parse.</summary>
    public string? ReloadContent()
    {
        lock (_lock)
        {
            try
            {
                var quiz = Quiz.Load(_contentPath);
                _quiz = quiz;
                ClampToContent();
                Save();
                return null;
            }
            catch (Exception ex)
            {
                _log.LogWarning(ex, "quiz.json could not be read");
                return ex.Message;
            }
        }
    }

    // ---------------------------------------------------------------- views

    /// <summary>Everything the teams have answered, as a semicolon file Excel opens: the scores first, then one line per answer.</summary>
    public string Export()
    {
        static string Cell(string? t) => "\"" + (t ?? "").Replace("\"", "\"\"").Replace('\r', ' ').Replace('\n', ' ') + "\"";
        static string Mark(bool? c) => c switch { true => "rätt", false => "fel", _ => "" };
        var sb = new System.Text.StringBuilder();
        lock (_lock)
        {
            sb.AppendLine("Lag;Poäng");
            foreach (var t in _s.Teams.OrderByDescending(t => t.Score)) sb.AppendLine($"{Cell(t.Name)};{t.Score}");
            sb.AppendLine();
            sb.AppendLine("Omgång;Fråga;Frågetext;Facit;Lag;Svar;Rättat;Poäng");
            // The journey of the round that is on now; earlier journeys are already in the scores.
            if (Round is { } now)
                foreach (var t in _s.Teams)
                    if (_s.JourneyAnswers.TryGetValue(t.Id, out var j))
                        sb.AppendLine($"{Cell(now.Destination)};Resan;{Cell("Vart är vi på väg?")};{Cell(now.Destination)};{Cell(t.Name)};{Cell(j.Text)};{Mark(j.Correct)};{j.Points}");
            for (var r = 0; r < _quiz.Rounds.Count; r++)
            {
                var round = _quiz.Rounds[r];
                for (var i = 0; i < round.AllQuestions.Count; i++)
                {
                    if (!_s.Answers.TryGetValue($"{r}:{i}", out var answers)) continue;
                    var q = round.AllQuestions[i];
                    foreach (var t in _s.Teams)
                        if (answers.TryGetValue(t.Id, out var a))
                            sb.AppendLine($"{Cell(round.Destination)};{i + 1};{Cell(q.Text)};{Cell(q.Answer)};{Cell(t.Name)};{Cell(a.Text)};{Mark(a.Correct)};{a.Awarded?.ToString() ?? ""}");
                }
            }
        }
        return sb.ToString();
    }

    public Dictionary<string, object?> HostView()
    {
        lock (_lock) return View(null, host: true);
    }

    public Dictionary<string, object?> TeamView(string teamId)
    {
        lock (_lock) return View(teamId, host: false);
    }

    /// <summary>What a phone that has not joined a team yet may see.</summary>
    public object LobbyView()
    {
        lock (_lock)
        {
            return new
            {
                _quiz.Title,
                _s.Open,
                Joinable = _s.Open && _s.Phase == Phase.Lobby,
                Teams = _s.Teams.Select(t => new { t.Name, t.Color }).ToList(),
            };
        }
    }

    // What a client is sent. A team never gets a destination, an answer or another team's
    // answer before the game has reached the point where it is revealed.
    Dictionary<string, object?> View(string? teamId, bool host)
    {
        var s = _s;
        var r = Round;
        var v = new Dictionary<string, object?>
        {
            ["title"] = _quiz.Title,
            ["phase"] = s.Phase,
            ["open"] = s.Open,
            ["roundIndex"] = s.RoundIndex,
            ["roundCount"] = _quiz.Rounds.Count,
            ["me"] = teamId,
            ["teams"] = s.Teams.Select(t => new
            {
                t.Id,
                t.Name,
                t.Color,
                t.Score,
                Connected = _connections.Values.Count(c => c == t.Id),
                Token = host ? t.Token : null,
            }).ToList(),
        };

        if (host)
        {
            v["canUndo"] = _undo.Count > 0;
            v["lanUrl"] = LanUrl;
        }

        if (r is null || s.Phase is Phase.Lobby or Phase.Final) return v;

        v["levels"] = r.Clues.Select(c => c.Points).ToList();

        if (s.Phase is Phase.Journey or Phase.JourneyClosed)
        {
            v["clueIndex"] = s.ClueIndex;
            v["clue"] = r.Clues[s.ClueIndex];

            // Everyone sees who has answered and at how many points, never what.
            v["journeyAnswered"] = s.JourneyAnswers.Select(a => new { TeamId = a.Key, a.Value.Points }).ToList();
            if (teamId is not null && s.JourneyAnswers.TryGetValue(teamId, out var mine))
                v["myJourney"] = new { mine.Text, mine.Points };
            if (host) v["journeyAnswers"] = s.JourneyAnswers.ToDictionary(a => a.Key, a => a.Value);
        }

        var revealed = s.Phase >= Phase.Revealed;
        if (revealed)
        {
            v["destination"] = r.Destination;
            v["fact"] = r.Fact;
            v["journeyResults"] = s.JourneyAnswers.ToDictionary(a => a.Key, a => a.Value);
        }

        if (s.Phase == Phase.Question)
        {
            // Everything the host has opened in this round, so a team can go back to an earlier part.
            var cur = Math.Max(0, r.Units.FindIndex(u => u.Start == s.QuestionIndex));
            var unit = r.Units[cur];
            v["unitCount"] = r.Units.Count;
            // The host sees the part being read out; a team only what has been sent to the phones.
            var shown = host || s.QuestionSent ? cur + 1 : cur;
            v["sent"] = s.QuestionSent;
            v["current"] = host ? cur : shown - 1;
            v["units"] = r.Units.Take(shown).Select((u, n) => UnitView(r, u, n, secrets: host, host, current: n == cur)).ToList();

            // Everyone sees how far each team has come with what is on screen, never what they wrote.
            var onScreen = Enumerable.Range(unit.Start, unit.Count).ToList();
            v["answered"] = s.Teams.ToDictionary(t => t.Id, t => onScreen.Count(i => AnswersFor(s.RoundIndex, i).ContainsKey(t.Id)));
            if (host) v["answers"] = onScreen.ToDictionary(i => i.ToString(), i => AnswersFor(s.RoundIndex, i));
            if (teamId is not null)
                v["myAnswers"] = Enumerable.Range(0, unit.Start + unit.Count)
                    .Where(i => AnswersFor(s.RoundIndex, i).ContainsKey(teamId))
                    .ToDictionary(i => i.ToString(), i => AnswersFor(s.RoundIndex, i)[teamId]);
        }

        if (s.Phase == Phase.Grading)
        {
            // The reveal: the block being graded, its right answers and what every team wrote.
            var cur = Math.Max(0, r.Units.FindIndex(u => u.Start == s.QuestionIndex));
            var unit = r.Units[cur];
            v["grade"] = new
            {
                Unit = UnitView(r, unit, cur, secrets: true, host, current: false),
                UnitCount = r.Units.Count,
                r.Destination,
            };
            v["answers"] = Enumerable.Range(unit.Start, unit.Count).ToDictionary(i => i.ToString(), i => AnswersFor(s.RoundIndex, i));
        }

        if (host)
        {
            v["script"] = new
            {
                r.Destination,
                r.Intro,
                r.Fact,
                r.Clues,
            };
        }

        return v;
    }

    // One step of the questions as a client sees it: a single question or a block of them.
    // secrets: with the right answers. current: the one on screen, which is where a "who" clue shows.
    object UnitView(Round r, QuizUnit u, int ordinal, bool secrets, bool host, bool current) => new
    {
        Index = ordinal,
        Name = r.AllQuestions[u.Start].Block,
        Title = string.Join(" / ", Enumerable.Range(u.Start, u.Count).Select(i => r.AllQuestions[i].Theme)
            .Where(t => !string.IsNullOrWhiteSpace(t)).Distinct()),
        Questions = Enumerable.Range(u.Start, u.Count).Select((i, n) =>
        {
            var q = r.AllQuestions[i];
            var who = q.Type == "who" && q.Clues is { Count: > 0 };
            return new
            {
                Index = i,
                Label = u.Count > 1 ? ((char)('a' + n)).ToString() : "",
                q.Text,
                q.Type,
                q.Theme,
                q.Placeholder,
                q.Options,
                q.Points,
                q.Image,
                q.Reveal,
                q.Unit,
                q.IsMusic,
                Max = q.Type is "list" or "fill" ? q.Max : (int?)null,
                Slots = q.Type == "fill" ? q.Slots?.Select(x => new { x.Label, x.Given, Answer = x.Given || secrets ? x.Answer : null }).ToList() : null,
                Levels = who ? q.Clues!.Select(c => c.Points).ToList() : null,
                ClueIndex = who && current ? _s.QuestionClue : (int?)null,
                Clue = who && current ? q.Clues![Math.Min(_s.QuestionClue, q.Clues.Count - 1)] : null,
                Clues = who && secrets ? q.Clues : null,
                Answer = secrets ? q.Answer : null,
                HostNote = host ? q.HostNote : null,
            };
        }).ToList(),
    };

    // ---------------------------------------------------------------- persistence

    void Push()
    {
        _undo.Push(JsonSerializer.Serialize(_s, Json));
    }

    void Save()
    {
        try
        {
            var tmp = _statePath + ".tmp";
            File.WriteAllText(tmp, JsonSerializer.Serialize(_s, Json));
            File.Move(tmp, _statePath, overwrite: true);
        }
        catch (IOException ex)
        {
            _log.LogWarning(ex, "state.json could not be written");
        }
    }

    GameState LoadState()
    {
        GameState? state = null;
        try
        {
            if (File.Exists(_statePath))
                state = JsonSerializer.Deserialize<GameState>(File.ReadAllText(_statePath), Json);
        }
        catch (Exception ex) when (ex is IOException or JsonException)
        {
            _log.LogWarning(ex, "state.json could not be read; starting a new game");
        }

        state ??= new GameState();
        if (string.IsNullOrEmpty(state.HostPin))
            state.HostPin = RandomNumberGenerator.GetInt32(1000, 10000).ToString();
        _s = state;
        ClampToContent();
        return _s;
    }

    // The quiz file can change between runs; a saved position that no longer exists
    // sends the game back to the lobby rather than crashing on an index.
    void ClampToContent()
    {
        if (_s.Phase is Phase.Lobby or Phase.Final) return;
        var r = Round;
        var ok = r is not null
                 && _s.ClueIndex < r.Clues.Count
                 && (_s.Phase is not (Phase.Question or Phase.Grading) || r.Units.Any(u => u.Start == _s.QuestionIndex));
        if (ok) return;
        _s.Phase = Phase.Lobby;
        _s.Answers.Clear();
        _s.JourneyAnswers.Clear();
    }
}
