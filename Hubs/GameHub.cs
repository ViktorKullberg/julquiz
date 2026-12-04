using JulSparet.Game;
using Microsoft.AspNetCore.SignalR;

namespace JulSparet.Hubs;

public class GameHub(GameEngine engine) : Hub
{
    const string HostGroup = "host";
    const string LobbyGroup = "lobby";
    static string TeamGroup(string teamId) => "team:" + teamId;

    bool IsHost => Context.Items.ContainsKey("host");
    string? TeamId => Context.Items.TryGetValue("team", out var id) ? id as string : null;

    // ---- joining

    public async Task<bool> JoinHost(string pin)
    {
        if (!engine.CheckPin(pin)) return false;
        Context.Items["host"] = true;
        await Groups.AddToGroupAsync(Context.ConnectionId, HostGroup);
        await Clients.Caller.SendAsync("state", engine.HostView());
        return true;
    }

    /// <summary>A phone that has scanned the QR code but has no team yet: it follows the lobby.</summary>
    public async Task<object> WatchLobby()
    {
        await Groups.AddToGroupAsync(Context.ConnectionId, LobbyGroup);
        return engine.LobbyView();
    }

    public async Task<JoinResult> CreateTeam(string name)
    {
        var result = engine.CreateTeam(name);
        if (result.Token is not null) await Broadcast();
        return result;
    }

    public async Task<bool> JoinTeam(string token)
    {
        var teamId = engine.Connect(Context.ConnectionId, token);
        if (teamId is null) return false;
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, LobbyGroup);
        Context.Items["team"] = teamId;
        await Groups.AddToGroupAsync(Context.ConnectionId, TeamGroup(teamId));
        await Broadcast();
        return true;
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        if (engine.Disconnect(Context.ConnectionId)) await Broadcast();
        await base.OnDisconnectedAsync(exception);
    }

    // ---- teams

    public async Task<bool> SubmitJourney(string text)
    {
        if (TeamId is not { } id || !engine.SubmitJourney(id, text)) return false;
        await Broadcast();
        return true;
    }

    public async Task<bool> SubmitAnswer(int index, string text)
    {
        if (TeamId is not { } id || !engine.SubmitAnswer(id, index, text)) return false;
        await Broadcast();
        return true;
    }

    // ---- host

    public Task AddTeam(string name) => AsHost(() => engine.AddTeam(name));

    public async Task RemoveTeam(string teamId)
    {
        if (!IsHost) return;
        engine.RemoveTeam(teamId);
        await Clients.Group(TeamGroup(teamId)).SendAsync("removed");
        await Broadcast();
    }

    public Task Next() => AsHost(engine.Next);
    public Task CloseJourney() => AsHost(engine.CloseJourney);
    public Task GradeJourney(string teamId, bool correct) => AsHost(() => engine.GradeJourney(teamId, correct));
    public Task Grade(int index, string teamId, bool correct) => AsHost(() => engine.Grade(teamId, index, correct));
    public Task SetAwarded(int index, string teamId, int points) => AsHost(() => engine.SetAwarded(teamId, index, points));
    public Task AdjustScore(string teamId, int delta) => AsHost(() => engine.AdjustScore(teamId, delta));
    public Task Undo() => AsHost(engine.Undo);
    public Task ResetGame() => AsHost(engine.ResetGame);

    public async Task NewGame()
    {
        if (!IsHost) return;
        foreach (var teamId in engine.NewGame())
            await Clients.Group(TeamGroup(teamId)).SendAsync("removed");
        await Broadcast();
    }

    public async Task<string?> ReloadContent()
    {
        if (!IsHost) return "Inte spelledare";
        var error = engine.ReloadContent();
        await Broadcast();
        return error;
    }

    async Task AsHost(Action action)
    {
        if (!IsHost) return;
        action();
        await Broadcast();
    }

    // Everyone gets the whole picture after every change: the host its own view, each team one
    // with only what that team may see.
    async Task Broadcast()
    {
        await Clients.Group(HostGroup).SendAsync("state", engine.HostView());
        await Clients.Group(LobbyGroup).SendAsync("lobby", engine.LobbyView());
        foreach (var teamId in engine.TeamIds())
            await Clients.Group(TeamGroup(teamId)).SendAsync("state", engine.TeamView(teamId));
    }
}
