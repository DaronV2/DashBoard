class reservationContract {
    Acompte: number;
    lastName: string;
    firstName: string;
    sellPrice: number;
    race: RaceEnum;
    dogSex: DogSexEnum;
    date: Date;
    dogName: string;
    LofIfPortee: string;
    manOrWoman: string;
    address: string;

    constructor(
        Acompte: number,
        lastName: string,
        firstName: string,
        sellPrice: number,
        race: RaceEnum,
        dogSex: DogSexEnum,
        date: Date,
        dogName: string,
        LofIfPortee: string,
        manOrWoman: string,
        address: string,
    ) {
        this.Acompte = Acompte;
        this.lastName = lastName;
        this.firstName = firstName;
        this.sellPrice = sellPrice;
        this.race = race;
        this.dogSex = dogSex;
        this.date = date;
        this.dogName = dogName;
        this.LofIfPortee = LofIfPortee;
        this.manOrWoman = manOrWoman;
        this.address = address;
    }
}