// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// A test token for the Base Sepolia test network. It has no value. Anyone can take 100 once an hour from their own address.
contract TestVibes is ERC20 {
    uint256 public constant DRIP = 100e18;
    uint256 public constant COOLDOWN = 1 hours;

    mapping(address => uint256) public lastDrip;

    error TooSoon();

    constructor() ERC20("Vibes (test)", "VIBES") {}

    function faucet() external {
        if (block.timestamp < lastDrip[msg.sender] + COOLDOWN) revert TooSoon();
        lastDrip[msg.sender] = block.timestamp;
        _mint(msg.sender, DRIP);
    }
}
