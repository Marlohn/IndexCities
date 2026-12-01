using IndexCities.Simulation;
using IndexCities.Next;
static void Require(bool condition, string label)
{
    if (!condition) throw new InvalidOperationException(label);
}
const long second = 1_000_000;
var clock = new CausalClock(new DateTime(2028, 2, 28, 23, 59, 59, DateTimeKind.Utc));
var city = new PurchaseSlice(clock, 1, 0);
city.AddPerson(1, 100, 0);
city.AddPerson(2, 100, 2000);
city.TravelToShop(1, 1000, 2 * second);
city.TravelToShop(2, 1000, 2 * second);
Require(!city.TryPurchase(1, 1, 60), "Cannot purchase remotely");
clock.Schedule(2 * second, () => Require(city.TryPurchase(1, 1, 60), "First present buyer"));
clock.Schedule(2 * second, () => Require(!city.TryPurchase(2, 1, 60), "Cannot duplicate scarce stock"));
clock.AdvanceTo(second);
Require(clock.Calendar == new DateTime(2028, 2, 29, 0, 0, 0, DateTimeKind.Utc), "Leap day");
Require(city.Position(1) == 500 && city.Position(2) == 1500 && city.Stock == 1, "Position before arrival");
clock.AdvanceTo(2 * second);
Require(city.Stock == 0 && city.Carried(1) == 1 && city.Carried(2) == 0, "Material conservation");
Require(city.Cash(1) + city.Cash(2) + city.ShopCash == 200 && city.ShopCash == 60, "Money conservation");
Require(city.Facts.Select(f => f.Kind).SequenceEqual(new[] {"departure","departure","arrival","arrival","purchase"}), "Causal event order");
Require(city.Facts.Last().At == 2 * second && clock.Pending == 0, "Exact timestamp and empty agenda");
Console.WriteLine("NEXT_CAUSAL_SLICE_OK; 2 actors; free segments; scarce-stock transaction; partial contract only");

city.TravelHome(1, 2 * second);
clock.AdvanceTo(3 * second);
Require(city.HomeStock(1) == 0 && city.Carried(1) == 1, "No delivery in transit");
city.InterruptTrip(1);
Require(city.Position(1) == 500, "Interruption preserves position");
city.TravelHome(1, 2 * second);
clock.AdvanceTo(4 * second);
Require(city.HomeStock(1) == 0 && city.Carried(1) == 1 && city.Position(1) == 250, "Stale arrival cannot deliver");
clock.AdvanceTo(5 * second);
Require(city.HomeStock(1) == 1 && city.Carried(1) == 0 && city.Position(1) == 0, "Physical delivery");
Require(city.Stock + city.Carried(1) + city.Carried(2) + city.HomeStock(1) + city.HomeStock(2) == 1, "Material conservation after delivery");
Require(city.Facts.Count(f => f.Kind == "delivery") == 1 && city.Facts.Last().At == 5 * second, "Exactly one factual delivery");
Console.WriteLine("NEXT_DELIVERY_OK; interruption and stale arrival counterexample");

var conflictClock = new CausalClock(new DateTime(2028, 1, 1));
var region = new ConflictRegion(conflictClock);
var exits = new List<(int Actor, long At)>();
Require(region.TryEnter(1, 2 * second, () => exits.Add((1, conflictClock.Now))), "First admitted movement");
Require(!region.TryEnter(2, second, () => exits.Add((2, conflictClock.Now))), "Conflicting movement cannot enter");
conflictClock.AdvanceTo(second);
Require(region.Occupant == 1 && exits.Count == 0, "Physical occupancy persists offscreen");
Require(!region.TryEnter(2, second, () => exits.Add((2, conflictClock.Now))), "No early admission");
conflictClock.AdvanceTo(2 * second);
Require(region.Occupant is null && exits.SequenceEqual(new[] {(1, 2 * second)}), "Release only at exit");
Require(region.TryEnter(2, second, () => exits.Add((2, conflictClock.Now))), "Caller retries after release");
conflictClock.AdvanceTo(3 * second);
Require(region.Occupant is null && conflictClock.Pending == 0 &&
    exits.SequenceEqual(new[] {(1, 2 * second), (2, 3 * second)}), "No overlapping occupancy or fictitious exits");
Console.WriteLine("NEXT_CONFLICT_REGION_OK; exclusive occupancy only; priority and route integration pending");

var motionClock = new CausalClock(new DateTime(2028, 1, 1));
var motion = new PurchaseSlice(motionClock, 1, 0);
var crossing = new ConflictRegion(motionClock);
motion.AddPerson(1, 100, 0);
motion.AddPerson(2, 100, 2000);
// Fixture clearance only: not the real vehicle rear/geometry rule.
bool Clear(long x) => x <= 0 || x >= 2000;
Require(!motion.TryTravelThrough(2, 0, 2 * second, true, crossing, Clear, false), "Caller priority denies entry");
Require(motion.TryTravelThrough(1, 2000, 2 * second, true, crossing, Clear, true), "Admitted trajectory");
motionClock.AdvanceTo(second);
motion.InterruptTrip(1);
motionClock.AdvanceTo(2 * second);
Require(crossing.Occupant == 1 && motion.Position(1) == 1000, "Interrupted body retains region past stale arrival");
Require(!motion.TryTravelThrough(2, 0, second, true, crossing, Clear, true), "Second actor cannot enter");
Require(!motion.TryPurchase(2, 1, 60) && motion.Position(2) == 2000, "No fictitious arrival");
Require(motion.TryTravelThrough(1, 2000, second, true, crossing, Clear, true), "Resume occupied trajectory");
motionClock.AdvanceTo(3 * second);
Require(crossing.Occupant is null && motion.Position(1) == 2000, "Release at physical endpoint");
Require(motion.TryTravelThrough(2, 0, second, true, crossing, Clear, true), "Second enters after clearance");
motionClock.AdvanceTo(4 * second);
Require(crossing.Occupant is null && motion.Position(2) == 0 && motion.TryPurchase(2, 1, 60), "Second arrives physically");
Console.WriteLine("NEXT_MOTION_CONFLICT_OK; interrupted trajectory retains region; fixture clearance and caller priority only");

 // Regression: clearing a region is not necessarily arriving at home.
var deliveryClock = new CausalClock(new DateTime(2028, 1, 1));
var delivery = new PurchaseSlice(deliveryClock, 2, 0);
delivery.AddPerson(1, 100, 0);
delivery.TravelToShop(1, 3000, second);
deliveryClock.AdvanceTo(second);
Require(delivery.TryPurchase(1, 2, 30), "Purchase before return");
var foreignRegion = new ConflictRegion(new CausalClock(deliveryClock.Epoch));
bool rejected = false;
try { delivery.TryTravelThrough(1, 1000, second, false, foreignRegion, _ => true, true); }
catch (InvalidOperationException) { rejected = true; }
Require(rejected && foreignRegion.Occupant is null && deliveryClock.Pending == 0, "Reject foreign clock before mutation");
var returnRegion = new ConflictRegion(deliveryClock);
Require(delivery.TryTravelThrough(1, 1000, second, false, returnRegion, _ => true, true), "Intermediate return segment");
deliveryClock.AdvanceTo(2 * second);
Require(returnRegion.Occupant is null && delivery.Position(1) == 1000 && delivery.Carried(1) == 2 && delivery.HomeStock(1) == 0, "No delivery at intermediate clearance");
Require(!delivery.Facts.Any(f => f.Kind == "delivery"), "No fictitious delivery fact");
delivery.TravelHome(1, second);
deliveryClock.AdvanceTo(3 * second);
Require(delivery.HomeStock(1) == 2 && delivery.Carried(1) == 0 && delivery.Stock == 0, "Conservation at actual home");
Require(delivery.Facts.Count(f => f.Kind == "delivery") == 1 && delivery.Facts.Last().At == 3 * second, "Exactly one delivery at home");
Console.WriteLine("NEXT_INTERMEDIATE_DELIVERY_OK");

var legClock = new CausalClock(new DateTime(2028, 1, 1));
var legs = new PurchaseSlice(legClock, 0, 0);
legs.AddPerson(1, 0, -10000);
legs.AddPerson(2, 0, -10000);
var junction = new ConflictRegion(legClock);
var node = new RoadNode { Position = new Point(0, 0) };
var truck = new Vehicle { Position = new Point(0, -10), Heading = 0 };
bool Leg(long destination, params (Vehicle Body, Point Position, double Heading)[] rest) =>
    legs.TryTravelManoeuvreLeg(1, destination, second, false, junction, true, truck, node, rest);
Require(Leg(3500), "Start physical manoeuvre");
legClock.AdvanceTo(second);
Require(junction.Occupant == 1, "Centre beyond carriageway edge but rear inside");
truck.Position = new Point(0, 3.5);
Require(Leg(20000, (truck, node.Position, Math.PI)), "Move clear with planned re-entry");
legClock.AdvanceTo(2 * second);
Require(junction.Occupant == 1, "Clear body still owns its returning path");
Require(!legs.TryTravelManoeuvreLeg(2, 20000, second, false, junction, true, truck, node, []),
    "Second movement blocked while first can re-enter");
truck.Position = new Point(0, 20);
Require(Leg(30000), "Continue on clear path");
legClock.AdvanceTo(2 * second + second / 2);
legs.InterruptTrip(1);
legClock.AdvanceTo(3 * second);
Require(junction.Occupant == 1 && legs.Position(1) == 25000, "Interrupted release stays cancelled");
truck.Position = new Point(0, 25);
Require(Leg(30000), "Resume clear path");
legClock.AdvanceTo(4 * second);
Require(junction.Occupant is null, "Clear body and remaining path release the junction");
Console.WriteLine("NEXT_MANOEUVRE_CLEARANCE_OK");

static (CitySimulation City, Vehicle Side, Vehicle Main, RoadNode Node) CrossingFixture()
{
    var referenceSeed = new CitySimulation(42, new() { ExternalFamilyCandidates = 0 });
    int roadId = referenceSeed.State.NextId;
    for (int offset = -16; offset <= 16; offset += 4)
    {
        referenceSeed.State.Roads.Add(new() { Id = roadId++, Position = new(offset, 100) });
        if (offset != 0)
            referenceSeed.State.Roads.Add(new() { Id = roadId++, Position = new(0, 100 + offset) });
    }
    referenceSeed.State.NextId = roadId;
    var reference = new CitySimulation(referenceSeed.State);
    int Road(double x, double z) => reference.State.Roads.Single(r => r.Position == new Point(x, z)).Id;
    var crossingNode = reference.State.Roads.Single(r => r.Id == Road(0, 100));
    crossingNode.Control = JunctionControl.ThroughX;
    var sideRoad = reference.State.Vehicles[0];
    var mainRoad = reference.State.Vehicles[1];
    void Approach(Vehicle vehicle, Point position, double heading, List<int> route, double waitingSince)
    {
        vehicle.Status = VehicleStatus.Travelling;
        vehicle.Position = position;
        vehicle.Heading = heading;
        vehicle.Route = route;
        vehicle.RouteIndex = 2;
        vehicle.WaitingSince = waitingSince;
        vehicle.Fuel = 40;
    }
    Approach(sideRoad, new(1.65, 92), 0,
        Enumerable.Range(-2, 7).Select(i => Road(0, 100 + 4 * i)).ToList(), 1);
    Approach(mainRoad, new(-8, 98.35), Math.PI / 2,
        Enumerable.Range(-2, 7).Select(i => Road(4 * i, 100)).ToList(), 2);
    reference.State.ElapsedSeconds = 3;
    return (reference, sideRoad, mainRoad, crossingNode);
}

var (reference, sideRoad, mainRoad, crossingNode) = CrossingFixture();
var (physical, physicalSide, physicalMain, physicalNode) = CrossingFixture();
var crossingClock = new CausalClock(new DateTime(2028, 1, 1));
crossingClock.AdvanceTo(3 * second);
var realCrossing = new PurchaseSlice(crossingClock, 0, 0);
realCrossing.AddPerson(sideRoad.Id, 0, 0);
realCrossing.AddPerson(mainRoad.Id, 0, 0);
mainRoad.External = physicalMain.External = false;
mainRoad.DriverId = physicalMain.DriverId = null;
var stop = mainRoad.Position;
physical.Advance(1);
Require(!realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad) &&
    physicalMain.Position == stop && mainRoad.Position == stop && physicalMain.RouteIndex == mainRoad.RouteIndex &&
    physicalMain.IntersectionClaim is null && crossingClock.Pending == 0 && realCrossing.Facts.Count == 0,
    "Both engines hold a local truck without its driver before the junction");

(physical, physicalSide, physicalMain, physicalNode) = CrossingFixture();
mainRoad.External = true;
var originalFuel = mainRoad.FuelUnits;
// Exact wear per millimetre isolates distance from the engines' rounding per step.
reference.State.Tuning.ConditionWearPerMetre = physical.State.Tuning.ConditionWearPerMetre = .00001;
var initialCondition = mainRoad.ConditionUnits;
mainRoad.Fuel = .05;
Require(!realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad) &&
    mainRoad.Fuel == .05 && crossingClock.Pending == 0 && realCrossing.Facts.Count == 0,
    "Insufficient fuel leaves the crossing to the physical engine");
mainRoad.FuelUnits = originalFuel;
var measure = System.Diagnostics.Stopwatch.StartNew();
Require(!realCrossing.TryTravelStraightJunction(sideRoad.Id, reference, sideRoad) &&
    crossingClock.Pending == 0 && realCrossing.Facts.Count == 0 && sideRoad.IntersectionClaim is null,
    "Earlier request and longer wait do not outrank the through road");
Require(realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad) && mainRoad.IntersectionClaim is null,
    "Engine permits the through road while the causal region owns the local reservation");
crossingClock.AdvanceTo(4 * second);
realCrossing.InterruptTrip(mainRoad.Id);
physical.Advance(1);
Require(mainRoad.FuelUnits == physicalMain.FuelUnits && mainRoad.FuelUnits < originalFuel &&
    mainRoad.FuelBurnedLastStepUnits == physicalMain.FuelBurnedLastStepUnits,
    "Materialized crossing uses physical lane fuel for the first second");
Require(mainRoad.ConditionUnits == physicalMain.ConditionUnits && mainRoad.ConditionUnits < initialCondition,
    "Condition after one second agrees with physical movement");
Require(physicalMain.Position.Distance(mainRoad.Position) < .002 &&
    physicalMain.RouteIndex == mainRoad.RouteIndex && physicalMain.IntersectionClaim == physicalNode.Id &&
    physicalSide.Position == sideRoad.Position && physicalMain.WaitingSince == 0 &&
    mainRoad.WaitingSince == physicalMain.WaitingSince && sideRoad.WaitingSince == physicalSide.WaitingSince,
    "Physical step and causal traversal agree after one second with a competing approach");
Require(Math.Abs(mainRoad.Position.X + 1) < .002 && mainRoad.RouteIndex == 2,
    "Interruption materializes the in-flight pose without crossing the stop line twice");
crossingClock.AdvanceTo(6 * second);
Require(!realCrossing.TryTravelStraightJunction(sideRoad.Id, reference, sideRoad) &&
    !realCrossing.Facts.Any(f => f.Kind == "arrival"), "A cancelled arrival must not release an occupied crossing");
mainRoad.External = false;
Require(!realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad) &&
    crossingClock.Pending == 0 && !realCrossing.TryTravelStraightJunction(sideRoad.Id, reference, sideRoad),
    "Interrupted truck retains the occupied crossing while waiting for its driver");
mainRoad.External = true;
// Exit is x=8. The stopped truck at x=19 clears that pose but occupies
// the queue gap extending to x=16. It appeared while the winner was paused.
var queueBlocker = new Vehicle { Id = reference.State.NextId++, Status = VehicleStatus.Parked,
    Position = new Point(19, 98.35), Heading = mainRoad.Heading };
reference.State.Vehicles.Add(queueBlocker);
var interruptedPose = mainRoad.Position;
var interruptedIndex = mainRoad.RouteIndex;
var factsBeforeRetry = realCrossing.Facts.Count;
Require(!realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad) &&
    !realCrossing.TryTravelStraightJunction(sideRoad.Id, reference, sideRoad) &&
    mainRoad.Position == interruptedPose && mainRoad.RouteIndex == interruptedIndex &&
    crossingClock.Pending == 0 && realCrossing.Facts.Count == factsBeforeRetry,
    "Blocked downstream queue gap retains ownership without restarting movement");
queueBlocker.Position = new Point(30, 98.35);
Require(realCrossing.TryTravelStraightJunction(mainRoad.Id, reference, mainRoad), "Resume after queue gap clears");
crossingClock.AdvanceTo(8 * second);
Require(mainRoad.RouteIndex > 2 &&
    CitySimulation.ClearsSharedSpace(mainRoad, mainRoad.Position, mainRoad.Heading, crossingNode, []),
    "Advance the live route only upon reaching the engine's clear lane pose");
Require(realCrossing.TryTravelStraightJunction(sideRoad.Id, reference, sideRoad),
    "Losing approach can enter once the winner physically clears");
crossingClock.AdvanceTo(11 * second);
measure.Stop();
Require(sideRoad.RouteIndex > 2 && crossingClock.Pending == 0 &&
    realCrossing.Facts.Where(f => f.Kind == "arrival").Select(f => f.Person).SequenceEqual([mainRoad.Id, sideRoad.Id]) &&
    realCrossing.Facts.Count == 6, "Two real arrivals, three starts and one interruption, with no invented delivery");
Console.WriteLine(FormattableString.Invariant(
    $"NEXT_REAL_JUNCTION_OK; 2 vehicles; 6 movement facts; isolated elapsed_ms={measure.Elapsed.TotalMilliseconds:F3}"));

var (nodeCity, waitingTruck, movingTruck, _) = CrossingFixture();
var (stepCity, _, stepTruck, _) = CrossingFixture();
var nodeClock = new CausalClock(new DateTime(2028, 1, 1));
nodeClock.AdvanceTo(3 * second);
var nodeSlice = new PurchaseSlice(nodeClock, 0, 0);
nodeSlice.AddPerson(movingTruck.Id, 0, 0);
nodeSlice.AddPerson(waitingTruck.Id, 0, 0);
for (int elapsed = 1; elapsed <= 2; elapsed++)
{
    Require(nodeSlice.TryTravelStraightJunction(movingTruck.Id, nodeCity, movingTruck), "Admit or resume winner");
    nodeClock.AdvanceTo((3 + elapsed) * second);
    nodeSlice.InterruptTrip(movingTruck.Id);
    stepCity.Advance(1);
    Require(stepTruck.Position.Distance(movingTruck.Position) <= .001 &&
        stepTruck.RouteIndex == movingTruck.RouteIndex, $"Materialized lane progress at second {elapsed}: reference {stepTruck.RouteIndex} at {stepTruck.Position}, candidate {movingTruck.RouteIndex} at {movingTruck.Position}");
}
Require(movingTruck.RouteIndex > 2 && !nodeSlice.TryTravelStraightJunction(waitingTruck.Id, nodeCity, waitingTruck),
    "Interrupted winner has crossed the node and still holds the unfinished manoeuvre");
Console.WriteLine("NEXT_JUNCTION_ROUTE_PROGRESS_OK");

static (long ReleaseUs, Point Exit) TimedRelease(bool interrupt)
{
    var (city, side, main, _) = CrossingFixture();
    var clock = new CausalClock(new DateTime(2028, 1, 1));
    var slice = new PurchaseSlice(clock, 0, 0);
    slice.AddPerson(main.Id, 0, 0);
    slice.AddPerson(side.Id, 0, 0);
    var initialCondition = main.ConditionUnits;
    Require(slice.TryTravelStraightJunction(main.Id, city, main), "Start measured traversal");
    if (interrupt)
    {
        var waitingSince = main.WaitingSince;
        slice.InterruptTrip(main.Id);
        Require(waitingSince > 0 && main.WaitingSince == waitingSince, "Zero active time preserves the wait");
        Require(slice.TryTravelStraightJunction(main.Id, city, main), "Resume after immediate interruption");
        for (int i = 0; i < 24; i++)
        {
            clock.AdvanceTo(clock.Now + 60);
            slice.InterruptTrip(main.Id);
            Require(main.WaitingSince == 0, "Sub-millimetre motion ends the wait");
            clock.AdvanceTo(clock.Now + 10);
            Require(!slice.TryTravelStraightJunction(side.Id, city, side), "Hold junction during pause");
            Require(slice.TryTravelStraightJunction(main.Id, city, main), "Resume sub-millimetre movement");
        }
    }
    clock.AdvanceTo(5_000_000);
    Require(main.WaitingSince == 0 && side.WaitingSince > 0, "Only the moving vehicle clears its wait");
    var expectedBurn = FixedPoint.Quantize(16 * city.FuelRate(main), FixedPoint.ResourceScale);
    Require(main.FuelUnits == FixedPoint.Quantize(40, FixedPoint.ResourceScale) - expectedBurn &&
        main.FuelBurnedLastStepUnits == expectedBurn, "Stops and repeated materialization charge the path once");
    var expectedWear = FixedPoint.Quantize(16 * city.State.Tuning.ConditionWearPerMetre, FixedPoint.PointScale);
    Require(expectedWear > 0 && main.ConditionUnits == Math.Max(0, initialCondition - expectedWear),
        "Repeated stops and stale arrivals charge wear only for distance driven");
    Console.WriteLine($"NEXT_JUNCTION_WEAR_OK interrupted={interrupt} wear_units={expectedWear}");
    Console.WriteLine($"NEXT_JUNCTION_FUEL_OK interrupted={interrupt} burned_units={expectedBurn}");
    var release = slice.Facts.Single(f => f.Kind == "arrival").At;
    Require(slice.TryTravelStraightJunction(side.Id, city, side), "Release admits competing vehicle");
    return (release, main.Position);
}
var continuous = TimedRelease(false);
var paused = TimedRelease(true);
Require(paused.ReleaseUs == continuous.ReleaseUs + 240 && paused.Exit == continuous.Exit,
    $"Only paused time delays release: continuous={continuous.ReleaseUs} paused={paused.ReleaseUs}");
static void ComparePhysicalHandoff(bool leaderFirst, (long ReleaseUs, Point Exit) causal)
{
    var (city, follower, leader, node) = CrossingFixture();
    if (leaderFirst)
        (leader.WaitingSince, follower.WaitingSince) = (follower.WaitingSince, leader.WaitingSince);
    var followerStart = follower.Position;
    var leaderStart = leader.Position;
    int claimRelease = 0, spaceRelease = 0, followerMotion = 0;
    bool heldClaim = false, heldSpace = false;
    for (int elapsed = 1; elapsed <= 5 && followerMotion == 0; elapsed++)
    {
        city.Advance(1);
        if (leader.IntersectionClaim == node.Id) heldClaim = true;
        else if (heldClaim && claimRelease == 0) claimRelease = elapsed;
        if (leader.ManoeuvreSpaces.Contains(node.Id)) heldSpace = true;
        else if (heldSpace && spaceRelease == 0) spaceRelease = elapsed;
        if (follower.Position != followerStart) followerMotion = elapsed;
    }

    Require((claimRelease - 1) * second < causal.ReleaseUs && causal.ReleaseUs <= claimRelease * second,
        "Causal exit lies within the observed physical claim release interval");
    Require(spaceRelease > 0 && followerMotion >= Math.Max(claimRelease, spaceRelease),
        "Physical handoff follows both claim and manoeuvre-space release");

    // Straight motion has one boundary on the outgoing side of this square.
    // Probe the body alone, independently of the reservation and sample clock.
    var clear = leaderStart.Distance(causal.Exit);
    var occupied = leaderStart.Distance(node.Position);
    Require(!CitySimulation.ClearsSharedSpace(leader, leaderStart.MoveTowards(causal.Exit, occupied),
        leader.Heading, node, []) && CitySimulation.ClearsSharedSpace(leader, causal.Exit, leader.Heading, node, []),
        "The outgoing body boundary lies between the crossing and the causal exit");
    for (int i = 0; i < 20; i++)
    {
        var at = (occupied + clear) / 2;
        if (CitySimulation.ClearsSharedSpace(leader, leaderStart.MoveTowards(causal.Exit, at), leader.Heading, node, []))
            clear = at;
        else
            occupied = at;
    }
    Require(clear < leaderStart.Distance(causal.Exit) - .001,
        "Body clearance precedes the selected clear lane point in this fixture");
    Console.WriteLine(FormattableString.Invariant(
        $"NEXT_JUNCTION_HANDOFF_OK leader_first={leaderFirst} causal_release_us={causal.ReleaseUs} distance_m={leaderStart.Distance(causal.Exit):F3} body_clear_m={clear:F3} physical_release_observed_s={claimRelease} space_release_observed_s={spaceRelease} competitor_motion_observed_s={followerMotion}"));
}
ComparePhysicalHandoff(false, continuous);
ComparePhysicalHandoff(true, continuous);

foreach (var blockerStatus in new[] { VehicleStatus.Parked, VehicleStatus.Stranded })
{
    var (changedCity, changedSide, changedMain, _) = CrossingFixture();
    var (blockedCity, blockedSide, blockedMain, blockedNode) = CrossingFixture();
    var changeClock = new CausalClock(new DateTime(2028, 1, 1));
    var changeSlice = new PurchaseSlice(changeClock, 0, 0);
    changeSlice.AddPerson(changedMain.Id, 0, 0);
    changeSlice.AddPerson(changedSide.Id, 0, 0);
    Require(changeSlice.TryTravelStraightJunction(changedMain.Id, changedCity, changedMain), "Admit before traffic change");
    changeClock.AdvanceTo(second);
    blockedCity.Advance(1);
    var sideStart = blockedSide.Position;
    Vehicle InsertBlocker(CitySimulation city, Vehicle leader)
    {
        var blocker = new Vehicle { Id = city.State.NextId++, Status = blockerStatus,
            Position = new Point(6, leader.Position.Z), Heading = leader.Heading };
        city.State.Vehicles.Add(blocker);
        return blocker;
    }
    var obstruction = InsertBlocker(changedCity, blockedMain);
    var onPath = obstruction.Position;
    obstruction.Position = new Point(onPath.X, onPath.Z + 100);
    Require(changeSlice.NotifyBodyPositionChanged(changedCity, obstruction) == 0 &&
        !changeSlice.Facts.Any(f => f.Kind == "interruption"), "Distant body wakes no active leg");
    obstruction.Position = onPath;
    InsertBlocker(blockedCity, blockedMain);
    Require(changeSlice.NotifyBodyPositionChanged(changedCity, obstruction) == 1 &&
        changeSlice.NotifyBodyPositionChanged(changedCity, obstruction) == 0,
        "Body change finds the active path once and skips the suspended path");
    Require(changedMain.Position.Distance(blockedMain.Position) <= .001 &&
        changedMain.RouteIndex == blockedMain.RouteIndex &&
        changeSlice.Facts.Single(f => f.Kind == "interruption").At == second,
        "A traffic change freezes the winner at its current physical pose");
    changeClock.AdvanceTo(5 * second);
    blockedCity.Advance(4);
    bool physicalHold = blockedSide.Position == sideStart && blockedMain.Position.X < obstruction.Position.X &&
        (blockedMain.IntersectionClaim == blockedNode.Id || blockedMain.ManoeuvreSpaces.Contains(blockedNode.Id));
    Console.WriteLine($"NEXT_BLOCKER_OBSERVATION status={blockerStatus} physical_hold={physicalHold} leader_x={blockedMain.Position.X} competitor_x={blockedSide.Position.X}");
    if (blockerStatus == VehicleStatus.Stranded)
        Require(physicalHold, "Stranded vehicle occupies the physical lane");
    Require(!changeSlice.TryTravelStraightJunction(changedSide.Id, changedCity, changedSide) &&
        !changeSlice.Facts.Any(f => f.Kind == "arrival"),
        "Obsolete causal arrival cannot release the blocked crossing");
    obstruction.Position = new Point(40, obstruction.Position.Z);
    Require(changeSlice.TryTravelStraightJunction(changedMain.Id, changedCity, changedMain), "Resume when lane opens");
    changeSlice.RecheckActiveJunction(changedMain.Id);
    changeClock.AdvanceTo(8 * second);
    Require(changeSlice.Facts.Count(f => f.Kind == "arrival") == 1 &&
        changeSlice.TryTravelStraightJunction(changedSide.Id, changedCity, changedSide),
        "Clear recheck preserves the remaining trip and admits the competitor only after exit");
}
Console.WriteLine("NEXT_ACTIVE_JUNCTION_BLOCKER_OK");
