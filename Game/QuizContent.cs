using System.Text.Json;
using System.Text.Json.Serialization;

namespace JulSparet.Game;

public class Quiz
{
    // What joins the items of an "order" answer, on the wire and on screen.
    public const string OrderSeparator = " › ";

    public string Title { get; set; } = "JulSpåret";
    public List<Round> Rounds { get; set; } = [];

    static readonly JsonSerializerOptions Options = new()
    {
        PropertyNameCaseInsensitive = true,
        ReadCommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
    };

    public static Quiz Load(string path)
    {
        var quiz = JsonSerializer.Deserialize<Quiz>(File.ReadAllText(path), Options) ?? new Quiz();

        // A round without a destination or clues is an unfilled template: leave it out.
        quiz.Rounds = quiz.Rounds
            .Where(r => !string.IsNullOrWhiteSpace(r.Destination) && r.Clues.Count > 0)
            .ToList();
        foreach (var round in quiz.Rounds)
        {
            round.Clues = round.Clues.OrderByDescending(c => c.Points).ToList();
            foreach (var q in round.Music) q.IsMusic = true;
            round.AllQuestions = [.. round.Questions, .. round.Music];
            foreach (var q in round.AllQuestions) Prepare(q);

            // Questions next to each other with the same "block" are shown and answered together.
            round.Units = [];
            for (var i = 0; i < round.AllQuestions.Count;)
            {
                var first = round.AllQuestions[i];
                var n = 1;
                if (CanShare(first))
                    while (i + n < round.AllQuestions.Count && CanShare(round.AllQuestions[i + n])
                           && round.AllQuestions[i + n].Block == first.Block) n++;
                round.Units.Add(new QuizUnit(i, n));
                i += n;
            }
        }
        return quiz;
    }

    // Only the plain kinds can share a screen; the ones everybody follows together stay alone.
    static bool CanShare(Question q) =>
        !string.IsNullOrWhiteSpace(q.Block) && !q.IsMusic && q.Reveal != "blur"
        && q.Type is "text" or "choice" or "number" or "list" or "fill";

    // An "order" question is written as the right order. The teams get the items mixed, the same
    // way every time, and the answer is the right order written out.
    static void Prepare(Question q)
    {
        if (q.Type == "who" && q.Clues is not null)
            q.Clues = q.Clues.OrderByDescending(c => c.Points).ToList();
        if (q.Type == "list" && q.Items is not null)
        {
            q.Max = Math.Clamp(q.Max, 1, Math.Max(1, q.Items.Count));
            q.Answer = string.Join(", ", q.Items);
        }
        if (q.Type == "fill" && q.Slots is not null)
        {
            // A list with gaps: one point for each gap filled in right.
            var open = q.Slots.Where(s => !s.Given).ToList();
            q.Max = Math.Max(1, open.Count);
            q.Answer = string.Join(" · ", open.Select(s => $"{s.Label} {s.Answer}".Trim()));
        }
        if (q.Type != "order" || q.Order is not { Count: > 1 }) return;
        q.Answer = string.Join(OrderSeparator, q.Order);
        var rng = new Random(StableSeed(q.Text));
        var mixed = q.Order.OrderBy(_ => rng.Next()).ToList();
        if (mixed.SequenceEqual(q.Order)) mixed.Reverse();
        q.Options = mixed;
    }

    static int StableSeed(string s)
    {
        unchecked
        {
            var h = 17;
            foreach (var c in s) h = h * 31 + c;
            return h;
        }
    }
}

public class Round
{
    public string Destination { get; set; } = "";

    // Other spellings of the destination that count as right without the host.
    public List<string>? Accept { get; set; }
    public string? Intro { get; set; }
    public string? Fact { get; set; }
    public List<Clue> Clues { get; set; } = [];
    public List<Question> Questions { get; set; } = [];
    public List<Question> Music { get; set; } = [];

    [JsonIgnore] public List<Question> AllQuestions { get; set; } = [];

    // What the host steps through: one question, or a block of them.
    [JsonIgnore] public List<QuizUnit> Units { get; set; } = [];
}

/// <summary>Count questions from index Start that are on screen together.</summary>
public record QuizUnit(int Start, int Count);

/// <summary>A row of a "fill" question: a label ("2003"), what belongs there, and whether the teams are given it.</summary>
public class Slot
{
    public string Label { get; set; } = "";
    public string Answer { get; set; } = "";
    public List<string>? Accept { get; set; }
    public bool Given { get; set; }
}

public class Clue
{
    public int Points { get; set; }
    public string Text { get; set; } = "";
}

public class Question
{
    // "choice"  pick one of Options; graded against Answer.
    // "text"    free text; the host judges (Accept lists spellings that pass by themselves).
    // "number"  closest to Answer wins; graded by the engine.
    // "order"   put Order in the right order; graded by the engine.
    // "who"     a small journey: Clues worth less and less; an answer is locked at the clue's points.
    // "list"    name up to Max of Items, one point each; the engine counts, the host can adjust.
    public string Type { get; set; } = "text";
    public string Text { get; set; } = "";
    // The subject, shown above the question: "Historia", "Sport", "Populärkultur" …
    public string? Theme { get; set; }

    // Questions next to each other with the same block ("1", "2" …) are answered on one screen.
    public string? Block { get; set; }

    // Not written yet: the game marks it so nobody mistakes it for a real question.
    public bool Placeholder { get; set; }

    public List<string>? Options { get; set; }
    public string Answer { get; set; } = "";
    public List<string>? Accept { get; set; }
    public int Points { get; set; } = 2;

    // A picture with the question: a file name in content/images, or a full address.
    public string? Image { get; set; }

    // "blur": the picture starts blurred and slowly sharpens while the question is open.
    public string? Reveal { get; set; }

    // Shown after a number, e.g. "meter".
    public string? Unit { get; set; }

    // The items of an "order" question, in the right order.
    public List<string>? Order { get; set; }

    // The clues of a "who" question, highest points first.
    public List<Clue>? Clues { get; set; }

    // Everything that counts in a "list" question, and how many a team may name (default 5).
    public List<string>? Items { get; set; }
    public int Max { get; set; } = 5;

    // The rows of a "fill" question, in the order they are shown.
    public List<Slot>? Slots { get; set; }

    // Shown to the host only, e.g. which song to play.
    public string? HostNote { get; set; }

    [JsonIgnore] public bool IsMusic { get; set; }
}
