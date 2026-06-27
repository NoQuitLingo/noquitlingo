from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any


def _words_from_lines(text: str) -> tuple[str, ...]:
    return tuple(line.strip() for line in text.splitlines() if line.strip())


def _dedupe_words(words: tuple[str, ...]) -> tuple[str, ...]:
    return tuple(dict.fromkeys(words))


_COMMON_REPRESENTATIVE_WORDS = (
    "hello",
    "beautiful",
    "simmer",
    "work",
    "run",
)

_COMMON_BATCH_WORDS = (
    "hello",
    "Hello",
    "Hello!",
    "beautiful",
    "beauty",
    "quick",
    "quickly",
    "slowly",
    "apple",
    "banana",
    "book",
    "house",
    "water",
    "music",
    "friend",
    "study",
    "learn",
    "language",
    "dictionary",
    "simmer",
    "work",
    "run",
    "RUN",
    "get",
    "set",
    "take",
    "make",
    "go",
    "come",
    "turn",
    "bring",
    "break",
    "hold",
    "put",
    "give",
    "look",
    "keep",
    "move",
    "light",
    "spring",
    "change",
    "point",
    "play",
    "open",
    "close",
    "right",
    "left",
    "present",
    "object",
    "record",
    "minute",
    "content",
    "lead",
    "wind",
    "tear",
    "bow",
    "fair",
    "fine",
    "business",
    "question",
    "problem",
    "decision",
    "attention",
    "opportunity",
    "risk",
    "effect",
    "evidence",
    "children",
    "mice",
    "went",
    "better",
    "best",
    "mother-in-law",
    "well-being",
    "self-esteem",
    "rock'n'roll",
    "don't",
    "give up",
    "look up",
    "take off",
    "put up with",
    "in spite of",
    "nonexistentwordzz",
)

_PARSER_STRESS_ADDITIONAL_WORDS = _words_from_lines(
    """
    call off
    carry on
    come across
    come up with
    get along
    get over
    go on
    hand in
    look after
    pick up
    run into
    set up
    turn down
    work out
    break down
    bring up
    look forward to
    state-of-the-art
    long-term
    cost-effective
    child-friendly
    editor-in-chief
    passer-by
    runner-up
    twenty-one
    user-friendly
    can't
    won't
    it's
    they're
    you're
    we're
    I've
    John's
    U.S.
    US
    iPhone
    e-mail
    anti-inflammatory
    COVID-19
    ran
    running
    worked
    works
    studies
    studied
    leaves
    men
    women
    feet
    teeth
    geese
    worse
    worst
    larger
    largest
    dove
    invalid
    row
    Polish
    polish
    refuse
    console
    entrance
    permit
    suspect
    contract
    conduct
    digest
    escort
    graduate
    intimate
    qwertyuiopasdf
    blorf
    about
    above
    across
    act
    action
    active
    activity
    actually
    add
    address
    adult
    advance
    advantage
    advice
    advise
    affect
    afford
    afraid
    after
    again
    against
    age
    agency
    agent
    agree
    agreement
    ahead
    air
    allow
    almost
    alone
    along
    already
    also
    although
    always
    among
    amount
    analysis
    animal
    answer
    appear
    apply
    approach
    area
    argue
    arm
    around
    arrive
    art
    article
    artist
    assume
    attack
    attempt
    avoid
    away
    baby
    back
    bad
    bag
    ball
    bank
    bar
    base
    basic
    bass
    beat
    because
    become
    before
    begin
    behavior
    behind
    believe
    benefit
    big
    bill
    bit
    black
    blood
    blue
    board
    body
    bond
    born
    box
    boy
    brain
    branch
    bridge
    budget
    build
    building
    campaign
    cancer
    candidate
    capital
    car
    care
    career
    carry
    case
    catch
    cause
    cell
    center
    central
    century
    certain
    certainly
    challenge
    chance
    character
    charge
    check
    child
    choice
    choose
    church
    citizen
    city
    civil
    claim
    class
    clear
    clearly
    client
    climb
    coach
    cold
    college
    color
    commercial
    common
    community
    company
    compare
    computer
    concern
    condition
    consider
    consumer
    contain
    continue
    control
    cost
    could
    country
    couple
    course
    court
    cover
    create
    crime
    cultural
    culture
    cup
    current
    customer
    cut
    data
    day
    dead
    deal
    debate
    decade
    decide
    deep
    defense
    degree
    demand
    describe
    design
    detail
    determine
    develop
    development
    die
    difference
    different
    difficult
    dinner
    direction
    director
    discover
    discuss
    disease
    do
    doctor
    door
    down
    draw
    dream
    drive
    drop
    during
    each
    early
    east
    easy
    eat
    economic
    education
    effort
    eight
    either
    election
    else
    employee
    end
    energy
    enjoy
    enough
    enter
    entire
    environment
    especially
    establish
    even
    evening
    event
    ever
    every
    everybody
    everyone
    everything
    exactly
    example
    executive
    exist
    expect
    experience
    expert
    explain
    eye
    face
    fact
    factor
    fail
    fall
    family
    fast
    father
    fear
    federal
    feeling
    few
    field
    fight
    figure
    fill
    film
    final
    finally
    financial
    find
    fire
    firm
    fish
    five
    floor
    fly
    focus
    follow
    food
    foot
    force
    foreign
    forget
    form
    former
    forward
    four
    free
    front
    full
    fund
    future
    game
    garden
    general
    generation
    girl
    glass
    goal
    good
    government
    great
    green
    ground
    group
    grow
    growth
    guess
    gun
    guy
    hair
    half
    hand
    happen
    happy
    hard
    have
    he
    head
    health
    hear
    heart
    heat
    heavy
    help
    her
    here
    high
    him
    himself
    history
    hit
    home
    hope
    hospital
    hot
    hotel
    hour
    human
    hundred
    husband
    idea
    identify
    image
    imagine
    impact
    important
    improve
    include
    including
    increase
    indeed
    indicate
    individual
    industry
    information
    inside
    instead
    institution
    interest
    interesting
    international
    interview
    into
    investment
    involve
    issue
    item
    its
    itself
    job
    join
    just
    key
    kid
    kill
    kind
    kitchen
    know
    knowledge
    land
    large
    later
    laugh
    law
    lawyer
    lay
    leader
    leave
    legal
    less
    letter
    level
    lie
    life
    like
    line
    list
    listen
    little
    live
    local
    long
    lose
    loss
    lot
    love
    low
    machine
    magazine
    main
    maintain
    major
    majority
    man
    manage
    management
    manager
    market
    marriage
    material
    matter
    may
    maybe
    me
    mean
    measure
    media
    medical
    meet
    member
    memory
    mention
    method
    middle
    might
    military
    mind
    miss
    mission
    model
    modern
    moment
    money
    month
    more
    morning
    most
    mother
    mouth
    movement
    movie
    Mr.
    Mrs.
    much
    must
    name
    nation
    national
    natural
    nature
    near
    nearly
    necessary
    need
    network
    never
    new
    news
    newspaper
    next
    nice
    night
    no
    none
    north
    note
    nothing
    notice
    now
    number
    occur
    off
    offer
    office
    officer
    official
    often
    oil
    old
    once
    one
    only
    onto
    operation
    option
    order
    organization
    other
    others
    our
    out
    outside
    over
    owner
    page
    pain
    painting
    paper
    parent
    part
    participant
    particular
    particularly
    partner
    party
    pass
    past
    patient
    pattern
    pay
    peace
    people
    per
    perform
    performance
    perhaps
    period
    person
    personal
    phone
    physical
    pick
    picture
    piece
    place
    plan
    plant
    player
    PM
    police
    policy
    political
    politics
    poor
    popular
    position
    possible
    power
    practice
    prepare
    president
    pressure
    pretty
    prevent
    price
    private
    probably
    process
    produce
    product
    production
    professional
    professor
    program
    project
    property
    protect
    prove
    provide
    public
    pull
    purpose
    push
    quality
    quite
    race
    radio
    raise
    range
    rate
    rather
    reach
    read
    ready
    realize
    reason
    receive
    recent
    recently
    recognize
    reduce
    reflect
    region
    relate
    relationship
    religious
    remain
    remember
    remove
    report
    represent
    require
    research
    resource
    respond
    response
    responsibility
    rest
    result
    return
    reveal
    rich
    rise
    road
    rock
    role
    room
    rule
    safe
    same
    save
    say
    scene
    school
    science
    scientist
    score
    sea
    season
    seat
    second
    section
    security
    seek
    seem
    sell
    send
    senior
    sense
    series
    serious
    serve
    service
    seven
    several
    sex
    sexual
    shake
    share
    she
    shoot
    short
    shot
    should
    shoulder
    show
    side
    sign
    significant
    similar
    simple
    simply
    since
    sing
    single
    sister
    sit
    site
    situation
    six
    size
    skill
    skin
    small
    smile
    social
    society
    soldier
    some
    somebody
    someone
    something
    sometimes
    son
    song
    soon
    sort
    sound
    source
    south
    southern
    space
    speak
    special
    specific
    speech
    spend
    sport
    staff
    stage
    stand
    standard
    star
    start
    state
    statement
    station
    stay
    step
    still
    stock
    stop
    store
    story
    strategy
    street
    strong
    structure
    student
    style
    subject
    successful
    such
    suddenly
    suffer
    suggest
    summer
    support
    sure
    surface
    system
    table
    task
    tax
    teach
    teacher
    team
    technology
    television
    tell
    ten
    tend
    term
    test
    than
    thank
    that
    their
    them
    themselves
    then
    theory
    there
    these
    they
    thing
    think
    third
    this
    those
    though
    thought
    thousand
    threat
    three
    through
    throughout
    throw
    thus
    time
    to
    today
    together
    tonight
    too
    top
    total
    tough
    toward
    town
    trade
    training
    travel
    treat
    treatment
    tree
    trial
    trip
    trouble
    true
    truth
    try
    two
    type
    under
    understand
    unit
    until
    up
    upon
    us
    use
    usually
    value
    various
    very
    victim
    view
    violence
    visit
    voice
    vote
    wait
    walk
    wall
    want
    war
    watch
    way
    we
    weapon
    wear
    week
    weight
    west
    western
    what
    whatever
    when
    where
    whether
    which
    while
    white
    who
    whole
    whom
    whose
    why
    wide
    wife
    will
    win
    window
    wish
    with
    within
    without
    woman
    wonder
    word
    worker
    world
    worry
    would
    write
    writer
    wrong
    yard
    yeah
    year
    yes
    yet
    you
    young
    your
    yourself
    call off
    carry on
    come across
    come up with
    get along
    get over
    go on
    hand in
    look after
    pick up
    run into
    set up
    turn down
    work out
    break down
    bring up
    look forward to
    state-of-the-art
    long-term
    cost-effective
    child-friendly
    editor-in-chief
    passer-by
    runner-up
    twenty-one
    user-friendly
    can't
    won't
    it's
    they're
    you're
    we're
    I've
    John's
    U.S.
    US
    iPhone
    e-mail
    anti-inflammatory
    COVID-19
    ran
    running
    worked
    works
    studies
    studied
    leaves
    men
    women
    feet
    teeth
    geese
    worse
    worst
    larger
    largest
    more
    most
    dove
    invalid
    row
    Polish
    polish
    refuse
    console
    entrance
    permit
    suspect
    contract
    conduct
    digest
    escort
    graduate
    intimate
    minute
    present
    project
    subject
    close
    live
    read
    qwertyuiopasdf
    blorf
    """
)

_PARSER_STRESS_500_WORD_COUNT = 500
_PARSER_STRESS_500_WORDS = _dedupe_words(
    _COMMON_BATCH_WORDS + _PARSER_STRESS_ADDITIONAL_WORDS
)[:_PARSER_STRESS_500_WORD_COUNT]

_SMOKE_WORDS = (
    "hello",
    "Hello!",
    "run",
    "ski run",
    "work",
    "dictionary",
    "beautiful",
    "quickly",
    "spring",
    "mother-in-law",
    "give up",
    "nonexistentwordzz",
)

_BENCHMARK_WORD_PROFILES = {
    "default": _COMMON_BATCH_WORDS,
    "parser-coverage": _COMMON_BATCH_WORDS,
    "parser-stress-500": _PARSER_STRESS_500_WORDS,
    "smoke": _SMOKE_WORDS,
}

_BENCHMARK_DIVERSITY_REQUIREMENTS = {
    "short_simple_words": (
        "hello",
        "apple",
        "book",
    ),
    "high_frequency_complex_verbs": (
        "run",
        "go",
        "get",
        "make",
        "take",
        "set",
        "work",
    ),
    "adjective_adverb_cases": (
        "beautiful",
        "quickly",
    ),
    "multi_sense_nouns": (
        "light",
        "point",
        "spring",
    ),
    "phrase_or_hyphenated_cases": (
        "mother-in-law",
        "well-being",
        "give up",
        "look up",
        "take off",
    ),
    "homograph_cases": (
        "light",
        "spring",
        "present",
        "object",
        "record",
        "minute",
        "lead",
        "wind",
        "bow",
    ),
    "inflection_and_comparison_cases": (
        "children",
        "mice",
        "went",
        "better",
        "best",
    ),
    "collocation_dense_nouns": (
        "business",
        "question",
        "problem",
        "decision",
        "attention",
    ),
    "misses": (
        "nonexistentwordzz",
    ),
    "case_variants": (
        "Hello",
        "RUN",
    ),
}


@dataclass(frozen=True)
class BenchmarkIntegrityCase:
    word: str
    min_entries: int = 0
    min_senses: int = 0
    min_examples: int = 0
    min_phrasal_verbs: int = 0


@dataclass(frozen=True)
class BenchmarkSourceCorpus:
    representative_cases: tuple[BenchmarkIntegrityCase, ...]
    batch_words: tuple[str, ...]

    @property
    def representative_words(self) -> tuple[str, ...]:
        return tuple(case.word for case in self.representative_cases)

    @property
    def representative_cases_by_word(self) -> dict[str, BenchmarkIntegrityCase]:
        return {case.word: case for case in self.representative_cases}

    @property
    def parser_fixture_words(self) -> tuple[str, ...]:
        return self.representative_words


@dataclass(frozen=True)
class BenchmarkCorpus:
    sources: dict[str, BenchmarkSourceCorpus]


def _percentile(samples: list[float], percentile: float) -> float:
    if not samples:
        return 0.0
    if percentile <= 0:
        return min(samples)
    if percentile >= 100:
        return max(samples)

    ordered = sorted(samples)
    index = math.ceil((percentile / 100) * len(ordered)) - 1
    index = max(0, min(index, len(ordered) - 1))
    return ordered[index]


def summarize_samples(samples: list[float]) -> dict[str, float | int]:
    if not samples:
        return {
            "count": 0,
            "min_ms": 0.0,
            "p50_ms": 0.0,
            "p95_ms": 0.0,
            "p99_ms": 0.0,
            "max_ms": 0.0,
            "mean_ms": 0.0,
        }

    ordered = sorted(samples)
    return {
        "count": len(ordered),
        "min_ms": ordered[0],
        "p50_ms": _percentile(ordered, 50),
        "p95_ms": _percentile(ordered, 95),
        "p99_ms": _percentile(ordered, 99),
        "max_ms": ordered[-1],
        "mean_ms": sum(ordered) / len(ordered),
    }


def build_benchmark_corpus_diversity_report(words: list[str]) -> dict[str, Any]:
    unique_words = list(dict.fromkeys(words))
    word_set = set(unique_words)
    categories: dict[str, dict[str, Any]] = {}
    missing_categories: list[str] = []
    missing_words: list[str] = []

    for name, required_words in _BENCHMARK_DIVERSITY_REQUIREMENTS.items():
        present = [word for word in required_words if word in word_set]
        missing = [word for word in required_words if word not in word_set]
        passed = not missing
        if not passed:
            missing_categories.append(name)
            missing_words.extend(missing)
        categories[name] = {
            "required_words": list(required_words),
            "present_words": present,
            "missing_words": missing,
            "passed": passed,
        }

    return {
        "passed": not missing_categories,
        "word_count": len(unique_words),
        "required_category_count": len(_BENCHMARK_DIVERSITY_REQUIREMENTS),
        "passed_category_count": (
            len(_BENCHMARK_DIVERSITY_REQUIREMENTS) - len(missing_categories)
        ),
        "missing_categories": missing_categories,
        "missing_words": list(dict.fromkeys(missing_words)),
        "categories": categories,
    }


def get_benchmark_word_profiles() -> tuple[str, ...]:
    return tuple(_BENCHMARK_WORD_PROFILES)


def get_benchmark_words(profile: str = "default") -> tuple[str, ...]:
    try:
        return _BENCHMARK_WORD_PROFILES[profile]
    except KeyError as exc:
        profiles = ", ".join(get_benchmark_word_profiles())
        raise ValueError(
            f"unknown benchmark word profile {profile!r}; choices: {profiles}"
        ) from exc


_COLLINS_REPRESENTATIVE_CASES = (
    BenchmarkIntegrityCase(word="hello", min_senses=2, min_examples=2),
    BenchmarkIntegrityCase(word="beautiful", min_senses=2, min_examples=2),
    BenchmarkIntegrityCase(
        word="simmer", min_senses=2, min_examples=2, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="work", min_senses=5, min_examples=5, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="run", min_senses=5, min_examples=5, min_phrasal_verbs=3
    ),
)

_LDOCE_REPRESENTATIVE_CASES = (
    BenchmarkIntegrityCase(word="hello", min_entries=1, min_senses=3, min_examples=3),
    BenchmarkIntegrityCase(
        word="beautiful", min_entries=1, min_senses=2, min_examples=2
    ),
    BenchmarkIntegrityCase(
        word="simmer", min_entries=1, min_senses=2, min_examples=2, min_phrasal_verbs=1
    ),
    BenchmarkIntegrityCase(
        word="work", min_entries=1, min_senses=8, min_examples=8, min_phrasal_verbs=3
    ),
    BenchmarkIntegrityCase(
        word="run", min_entries=1, min_senses=8, min_examples=8, min_phrasal_verbs=3
    ),
)


def get_benchmark_corpus() -> BenchmarkCorpus:
    return BenchmarkCorpus(
        sources={
            "collins": BenchmarkSourceCorpus(
                representative_cases=_COLLINS_REPRESENTATIVE_CASES,
                batch_words=_COMMON_BATCH_WORDS,
            ),
            "ldoce": BenchmarkSourceCorpus(
                representative_cases=_LDOCE_REPRESENTATIVE_CASES,
                batch_words=_COMMON_BATCH_WORDS,
            ),
        }
    )
