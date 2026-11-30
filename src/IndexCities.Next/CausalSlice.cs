namespace IndexCities.Next;

/// <summary>One monotonic calendar in existing canonical microseconds. No global tick.</summary>
public sealed class CausalClock
{
    private readonly PriorityQueue<Action, (long At, long Order)> agenda = new();
    private long sequence;
    private bool advancing;
    public long Now { get; private set; }
    public DateTime Epoch { get; }
    public DateTime Calendar => Epoch.AddTicks(checked(Now * 10));
    public int Pending => agenda.Count;
    public CausalClock(DateTime epoch) => Epoch = epoch;
    public void Schedule(long at, Action action)
    {
        ArgumentNullException.ThrowIfNull(action);
        if (at < Now) throw new ArgumentOutOfRangeException(nameof(at));
        agenda.Enqueue(action, (at, checked(sequence++)));
    }
    public void AdvanceTo(long at)
    {
        if (at < Now) throw new ArgumentOutOfRangeException(nameof(at));
        if (advancing) throw new InvalidOperationException("Reentrant clock advance");
        _ = Epoch.AddTicks(checked(at * 10));
        advancing = true;
        try
        {
            while (agenda.TryPeek(out _, out var key) && key.At <= at)
            {
                var action = agenda.Dequeue();
                Now = key.At;
                action();
            }
            Now = at;
        }
        finally { advancing = false; }
    }
}

/// <summary>Unobstructed straight segment only; conflicts and rerouting are not implemented.</summary>
public readonly record struct FreeSegment(long OriginMm, long DestinationMm, long StartUs, long EndUs)
{
    public long PositionAt(long time)
    {
        if (EndUs <= StartUs) throw new InvalidOperationException("Invalid segment duration");
        if (time <= StartUs) return OriginMm;
        if (time >= EndUs) return DestinationMm;
        // Exact integer ratio, with truncation only at the requested coordinate.
        return checked((long)((Int128)OriginMm + ((Int128)DestinationMm - OriginMm) *
            (time - StartUs) / (EndUs - StartUs)));
    }
}

/// <summary>Minimal causal movement and purchase slice, not full retail/traffic rules.</summary>
public sealed class PurchaseSlice
{
    public sealed record Fact(long At, int Person, string Kind, long Amount);
    private sealed class Person
    {
        public long Cash;
        public long Carried;
        public bool AtShop;
        public FreeSegment? Route;
        public long Position;
    }
    private readonly Dictionary<int, Person> people = new();
    private readonly List<Fact> facts = new();
    public CausalClock Clock { get; }
    public long Stock { get; private set; }
    public long ShopCash { get; private set; }
    public IReadOnlyList<Fact> Facts => facts.AsReadOnly();
    public PurchaseSlice(CausalClock clock, long stock, long shopCash)
    {
        if (stock < 0 || shopCash < 0) throw new ArgumentOutOfRangeException();
        Clock = clock;
        Stock = stock;
        ShopCash = shopCash;
    }
    public void AddPerson(int id, long cash, long originMm)
    {
        if (cash < 0) throw new ArgumentOutOfRangeException(nameof(cash));
        people.Add(id, new Person { Cash = cash, Position = originMm });
    }
    public long Cash(int id) => people[id].Cash;
    public long Carried(int id) => people[id].Carried;
    public long Position(int id)
    {
        var p = people[id];
        return p.Route?.PositionAt(Clock.Now) ?? p.Position;
    }
    public void TravelToShop(int id, long destinationMm, long durationUs)
    {
        var p = people[id];
        if (p.Route is not null || durationUs <= 0 || p.Position == destinationMm)
            throw new InvalidOperationException("Invalid free trip");
        long end = checked(Clock.Now + durationUs);
        p.AtShop = false;
        p.Route = new(p.Position, destinationMm, Clock.Now, end);
        facts.Add(new(Clock.Now, id, "departure", 0));
        Clock.Schedule(end, () =>
        {
            p.Position = destinationMm;
            p.Route = null;
            p.AtShop = true;
            facts.Add(new(Clock.Now, id, "arrival", 0));
        });
    }
    public bool TryPurchase(int id, long units, long unitPriceCents)
    {
        var p = people[id];
        if (units <= 0 || unitPriceCents <= 0) throw new ArgumentOutOfRangeException();
        var price = checked(units * unitPriceCents);
        if (!p.AtShop || Stock < units || p.Cash < price) return false;
        var newShopCash = checked(ShopCash + price);
        var newCarried = checked(p.Carried + units);
        p.Cash -= price;
        ShopCash = newShopCash;
        Stock -= units;
        p.Carried = newCarried;
        facts.Add(new(Clock.Now, id, "purchase", units));
        return true;
    }
}
