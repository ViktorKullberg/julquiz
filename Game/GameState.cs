namespace JulSparet.Game;

// The order matters: the engine compares phases to decide what a client may see.
public enum Phase
{
    Lobby,
    RoundIntro,
    Journey,
    JourneyClosed,
    Revealed,
    Question,

    // A round is over: its answers are locked, but nothing is graded yet.
    Standings,

    // After the last round: the host goes through every question and the points are dealt out.
    Grading,
    Final,
}

public class Team
{
    public string Id { get; set; } = "";

    // Secret: it is what makes a phone this team. Only the host view gets it.
    public string Token { get; set; } = "";
    public string Name { get; set; } = "";
    public string Color { get; set; } = "";
    public int Score { get; set; }
}

public class TeamAnswer
{
    public string Text { get; set; } = "";

    // null = not graded yet (free text the host has not judged).
    public bool? Correct { get; set; }

    // What a right answer is worth when that is not simply the question's points: the clue's
    // points in a "who" question, the number of hits in a "list" question.
    public int? Awarded { get; set; }
}

/// <summary>A team's guess at the destination, locked at the points the clue was worth when it was sent.</summary>
public class JourneyAnswer
{
    public string Text { get; set; } = "";
    public int Points { get; set; }
    public bool? Correct { get; set; }
}

/// <summary>The answer to a team signing itself up: its token, or why it could not.</summary>
public record JoinResult(string? Token, string? Error);

public class GameState
{
    public string HostPin { get; set; } = "";
    public Phase Phase { get; set; } = Phase.Lobby;

    // True once the host has created a game: only then can teams sign themselves up.
    public bool Open { get; set; }
    public List<Team> Teams { get; set; } = [];
    public int NextTeamNumber { get; set; } = 1;

    public int RoundIndex { get; set; }
    public int ClueIndex { get; set; }
    public Dictionary<string, JourneyAnswer> JourneyAnswers { get; set; } = [];

    public int QuestionIndex { get; set; }

    // Which clue a "who" question is on.
    public int QuestionClue { get; set; }

    // The host reads a part of the round out before the phones get it: false until it is sent.
    public bool QuestionSent { get; set; }
    // Every answer of the evening: "round:question" -> team -> answer. Graded at the end.
    public Dictionary<string, Dictionary<string, TeamAnswer>> Answers { get; set; } = [];
}
