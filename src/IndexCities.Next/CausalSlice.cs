using IndexCities.Simulation;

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
        public long Home;
        public int Household;
        public long TripVersion;
        public long Carried;
        public bool AtShop;
        public FreeSegment? Route;
        public long Position;
        public ConflictRegion? Region;
        public JunctionLeg? Junction;
    }
    private sealed record JunctionLeg(CitySimulation Reference, Vehicle Vehicle, ConflictRegion Region,
        Point Origin, long OriginMm, Point Exit, int NextRouteIndex, long DestinationMm, double Speed,
        IReadOnlyList<(double Metres, int NextIndex)> Crossings, double FuelPerMetre, double WearPerMetre, long ActiveUs = 0)
    {
        public long ChargedFuelUnits { get; private set; }

        private long chargedWearUnits;

        public long FuelUnitsAt(long positionMm) =>
            FixedPoint.Quantize((positionMm - OriginMm) / 1000.0 * FuelPerMetre, FixedPoint.ResourceScale);

        public void AccountDistance(long positionMm)
        {
            var total = FuelUnitsAt(positionMm);
            var delta = total - ChargedFuelUnits;
            Vehicle.FuelUnits -= delta;
            Vehicle.FuelBurnedLastStepUnits += delta;
            ChargedFuelUnits = total;

            var wear = FixedPoint.Quantize((positionMm - OriginMm) / 1000.0 * WearPerMetre, FixedPoint.PointScale);
            Vehicle.ConditionUnits = Math.Max(0, Vehicle.ConditionUnits - (wear - chargedWearUnits));
            chargedWearUnits = wear;
        }
    }
    private readonly Dictionary<int, Person> people = new();
    private readonly Dictionary<(CitySimulation Reference, int Node), ConflictRegion> junctionRegions = new();
    private readonly Dictionary<CitySimulation, SortedSet<int>> activeJunctions = new();
    private readonly Dictionary<int, long> homeStock = new();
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
    public void AddPerson(int id, long cash, long originMm, int? household = null)
    {
        if (cash < 0) throw new ArgumentOutOfRangeException(nameof(cash));
        people.Add(id, new Person { Cash = cash, Position = originMm, Home = originMm, Household = household ?? id });
    }
    public long Cash(int id) => people[id].Cash;
    public long Carried(int id) => people[id].Carried;
    public long Position(int id)
    {
        var p = people[id];
        if (p.Route is { } route && p.Junction is { } leg)
        {
            var elapsedUs = leg.ActiveUs + (Clock.Now - route.StartUs);
            var travelledMm = Math.Round(leg.Speed * elapsedUs / 1000.0);
            var remainingMm = route.DestinationMm - leg.OriginMm;
            return checked(leg.OriginMm + Math.Min((long)travelledMm, remainingMm - 1));
        }
        return p.Route?.PositionAt(Clock.Now) ?? p.Position;
    }
    public void TravelToShop(int id, long destinationMm, long durationUs)
    {
        StartTrip(id, destinationMm, durationUs, true);
    }
    public void TravelHome(int id, long durationUs) => StartTrip(id, people[id].Home, durationUs, false);
    public long HomeStock(int id) => homeStock.GetValueOrDefault(people[id].Household);
    public void InterruptTrip(int id)
    {
        var p = people[id];
        if (p.Route is null) throw new InvalidOperationException("No active trip");
        var interruptedAt = Position(id);
        if (p.Junction is { } leg)
        {
            RemoveActiveJunction(leg.Reference, id);
            MaterializeJunctionPose(leg, interruptedAt, Clock.Now > p.Route.Value.StartUs);
            p.Junction = leg with { ActiveUs = checked(leg.ActiveUs + (Clock.Now - p.Route.Value.StartUs)) };
        }
        p.Position = interruptedAt;
        p.Route = null;
        p.TripVersion++;
        facts.Add(new(Clock.Now, id, "interruption", 0));
    }
    private static void MaterializeJunctionPose(JunctionLeg leg, long position, bool moved)
    {
        // Admission alone does not erase the wait. Positive active time on
        // this unobstructed leg means motion, even below pose resolution.
        leg.AccountDistance(position);
        if (moved) leg.Vehicle.WaitingSince = 0;
        var metres = (position - leg.OriginMm) / 1000.0;
        leg.Vehicle.Position = leg.Origin.MoveTowards(leg.Exit, metres);
        foreach (var crossing in leg.Crossings)
        {
            // Same one-millimetre arrival tolerance as physical lane movement.
            if (crossing.Metres > metres + .001) break;
            leg.Vehicle.RouteIndex = crossing.NextIndex;
        }
    }

    private void RemoveActiveJunction(CitySimulation reference, int id)
    {
        var active = activeJunctions[reference];
        active.Remove(id);
        if (active.Count == 0) activeJunctions.Remove(reference);
    }

    // Call after inserting or moving a body in the reference state at Clock.Now.
    // A body leaving a path cannot newly obstruct it. Resuming a stopped leg is explicit.
    public int NotifyBodyPositionChanged(CitySimulation reference, Vehicle body)
    {
        if (!activeJunctions.TryGetValue(reference, out var active)) return 0;
        var affected = new List<int>();
        foreach (int id in active)
        {
            var leg = people[id].Junction!;
            if (id != body.Id && CitySimulation.MayAffectStraightJunction(
                leg.Origin, leg.Exit, leg.Vehicle.Heading, body.Position))
                affected.Add(id);
        }
        // Rechecking can interrupt a trip and remove it from the active set.
        foreach (int id in affected) RecheckActiveJunction(id);
        return affected.Count;
    }

    // Called at the time of a traffic change for an affected active leg.
    // An invalidated arrival stays on the calendar but its version cannot release the region.
    public void RecheckActiveJunction(int id)
    {
        var p = people[id];
        if (p.Route is not { } route || p.Junction is not { } leg) return;
        MaterializeJunctionPose(leg, Position(id), Clock.Now > route.StartUs);
        if (!leg.Reference.CanResumeStraightJunction(leg.Vehicle, leg.Exit))
            InterruptTrip(id);
    }

    // Caller supplies an already selected movement and physical clearance predicate.
    // This slice does not decide junction priority or vehicle geometry.
    public bool TryTravelThrough(int id, long destinationMm, long durationUs, bool toShop,
        ConflictRegion region, Func<long, bool> isClear, bool priorityAllows)
    {
        ArgumentNullException.ThrowIfNull(isClear);
        if (!isClear(destinationMm)) throw new InvalidOperationException("Invalid region traversal");
        return TryStartRegionLeg(id, destinationMm, durationUs, toShop, region, priorityAllows, true);
    }

    // Straight leg of an already selected manoeuvre. The vehicle pose is the start
    // of this leg, facing its direction of travel. Remaining poses follow its end.
    public bool TryTravelManoeuvreLeg(int id, long destinationMm, long durationUs, bool toShop,
        ConflictRegion region, bool priorityAllows, Vehicle vehicle, RoadNode node,
        IReadOnlyList<(Vehicle Body, Point Position, double Heading)> remaining)
    {
        var metres = (double)Int128.Abs((Int128)destinationMm - Position(id)) / 1000;
        var heading = vehicle.Heading;
        var end = vehicle.Position + new Point(Math.Sin(heading) * metres, Math.Cos(heading) * metres);
        bool clears = CitySimulation.ClearsSharedSpace(vehicle, end, heading, node, remaining);
        return TryStartRegionLeg(id, destinationMm, durationUs, toShop, region, priorityAllows, clears);
    }

    // The reference city supplies the planned straight poses and the live admission
    // decision. This candidate owns this local movement; do not advance the reference
    // loop concurrently. Breakdown draws remain in the reference loop.
    public bool TryTravelStraightJunction(int id, CitySimulation reference, Vehicle vehicle)
    {
        var p = people[id];
        if (vehicle.Id != id || p.Route is not null || p.Region is not null && p.Junction is null)
            throw new InvalidOperationException("Invalid straight junction traversal");
        var leg = p.Junction;
        if (leg is null)
        {
            if (vehicle.RouteIndex <= 0 || vehicle.RouteIndex >= vehicle.Route.Count) return false;
            var key = (reference, vehicle.Route[vehicle.RouteIndex]);
            if (junctionRegions.TryGetValue(key, out var region) && region.Occupant.HasValue) return false;
            if (!reference.TryPreviewStraightJunction(vehicle, out var exit, out var next, out var crossings)) return false;
            long distanceMm = checked((long)Math.Round(vehicle.Position.Distance(exit) * 1000));
            double speed = reference.State.Tuning.VehicleSpeed;
            if (distanceMm <= 0 || !double.IsFinite(speed) || speed <= 0) return false;
            long destinationMm = checked(p.Position + distanceMm);
            var fuelRate = reference.FuelRate(vehicle);
            if (!double.IsFinite(fuelRate) || fuelRate < 0 ||
                vehicle.FuelUnits < FixedPoint.Quantize(distanceMm / 1000.0 * fuelRate, FixedPoint.ResourceScale))
                return false;
            if (region is null) junctionRegions.Add(key, region = new ConflictRegion(Clock));
            leg = new(reference, vehicle, region, vehicle.Position, p.Position, exit, next, destinationMm, speed, crossings, fuelRate,
                reference.State.Tuning.ConditionWearPerMetre);
        }
        else if (leg.Reference != reference || leg.Vehicle != vehicle)
            throw new InvalidOperationException("Interrupted traversal must resume on its admitted path");
        else if (vehicle.FuelUnits < leg.FuelUnitsAt(leg.DestinationMm) - leg.ChargedFuelUnits ||
            !reference.CanResumeStraightJunction(vehicle, leg.Exit)) return false;

        long duration = checked((long)Math.Ceiling((leg.DestinationMm - leg.OriginMm) * 1000.0 / leg.Speed) - leg.ActiveUs);
        return TryStartRegionLeg(id, leg.DestinationMm, duration, false, leg.Region, true, true, leg);
    }

    private bool TryStartRegionLeg(int id, long destinationMm, long durationUs, bool toShop,
        ConflictRegion region, bool priorityAllows, bool clearsAtEnd, JunctionLeg? junction = null)
    {
        ArgumentNullException.ThrowIfNull(region);
        if (!ReferenceEquals(region.Clock, Clock)) throw new InvalidOperationException("Region must share the causal clock");
        var p = people[id];
        if (p.Route is not null || (p.Junction is not null && junction is null) || durationUs <= 0 || p.Position == destinationMm)
            throw new InvalidOperationException("Invalid region traversal");
        _ = checked(Clock.Now + durationUs);
        if (p.Region != null && p.Region != region) throw new InvalidOperationException("Occupied region must be cleared first");
        if (p.Region == null && (!priorityAllows || !region.TryAcquire(id))) return false;
        p.Region = region;
        p.Junction = junction;
        StartTrip(id, destinationMm, durationUs, toShop, region, clearsAtEnd, junction);
        if (junction is not null)
        {
            if (!activeJunctions.TryGetValue(junction.Reference, out var active))
                activeJunctions.Add(junction.Reference, active = new());
            active.Add(id);
        }
        return true;
    }
    private void StartTrip(int id, long destinationMm, long durationUs, bool toShop, ConflictRegion? region = null, bool clearsAtEnd = true, JunctionLeg? junction = null)
    {
        var p = people[id];
        if (p.Route is not null || durationUs <= 0 || p.Position == destinationMm || p.Region != region)
            throw new InvalidOperationException("Invalid free trip");
        long end = checked(Clock.Now + durationUs);
        p.AtShop = false;
        p.Route = new(p.Position, destinationMm, Clock.Now, end);
        facts.Add(new(Clock.Now, id, "departure", 0));
        var version = ++p.TripVersion;
        Clock.Schedule(end, () =>
        {
            if (p.TripVersion != version) return;
            var delivered = junction is null && !toShop && destinationMm == p.Home ? p.Carried : 0;
            var newStock = checked(HomeStock(id) + delivered);
            p.Position = destinationMm;
            p.Route = null;
            p.AtShop = toShop;
            if (junction is not null)
            {
                RemoveActiveJunction(junction.Reference, id);
                junction.AccountDistance(destinationMm);
                junction.Vehicle.WaitingSince = 0;
                junction.Vehicle.Position = junction.Exit;
                junction.Vehicle.RouteIndex = junction.NextRouteIndex;
                p.Junction = null;
            }
            if (region != null && clearsAtEnd)
            {
                region.Release(id);
                p.Region = null;
            }
            facts.Add(new(Clock.Now, id, "arrival", 0));
            if (delivered > 0)
            {
                homeStock[p.Household] = newStock;
                p.Carried = 0;
                facts.Add(new(Clock.Now, id, "delivery", delivered));
            }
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

/// <summary>Exclusive physical conflict region. Admission order is supplied by the
/// caller's traffic rules; this primitive does not choose priority or routes.</summary>
public sealed class ConflictRegion
{
    private readonly CausalClock clock;
    private int? occupant;
    public ConflictRegion(CausalClock clock) => this.clock = clock;
    public int? Occupant => occupant;
    internal CausalClock Clock => clock;

    internal bool TryAcquire(int actor)
    {
        if (occupant.HasValue) return false;
        occupant = actor;
        return true;
    }
    internal void Release(int actor)
    {
        if (occupant != actor) throw new InvalidOperationException("Wrong region owner");
        occupant = null;
    }

    public bool TryEnter(int actor, long traversalUs, Action onExit)
    {
        ArgumentNullException.ThrowIfNull(onExit);
        if (traversalUs <= 0) throw new ArgumentOutOfRangeException(nameof(traversalUs));
        if (occupant.HasValue) return false;
        var end = checked(clock.Now + traversalUs);
        clock.Schedule(end, () =>
        {
            occupant = null;
            onExit();
        });
        occupant = actor;
        return true;
    }
}
